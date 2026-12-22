"""Une image source, deux variantes générées côté serveur, en WebP.

- Ordinateur : bandeau fin 10:1 (2400×240), depuis l'image « image ».
- Mobile : 3:1 (750×250), depuis l'image « image_mobile ». Les deux images sont obligatoires, chacune recadrée à son rapport.

Une image animée (GIF, WebP ou PNG animé) garde son animation : les variantes sont alors des WebP animés (boucle infinie), bien plus légers que le GIF
d'origine, avec un poids plafonné (900 Ko ordinateur, 450 Ko mobile). Si l'animation ne tient pas dans ce poids même en allégeant (qualité, puis une image sur
deux), l'image fixe (première image) est publiée et un message le dit clairement à l'administrateur."""
import threading
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

SIZES = {"desktop": (2400, 240), "mobile": (750, 250)}
RATIOS = {"desktop": 10, "mobile": 3}  # largeur / hauteur
IDEAL = {"desktop": "2400 × 240", "mobile": "750 × 250"}
# Tailles conseillées, jamais exigées : toute image est acceptée, recadrée et agrandie au besoin. En dessous, un message prévient seulement qu'elle peut paraître floue.
MIN_STILL = {"desktop": (1600, 160), "mobile": (600, 200)}
MIN_ANIMATED = {"desktop": (800, 80), "mobile": (450, 150)}
MAX_SOURCE_BYTES = 5 * 1024 * 1024
# Audit A21 : à 40 Mpx un PNG faisait monter la mémoire de 336 Mo et un GIF de 7,8 Mpx × 400 images en prenait 289 Mo, sur une instance de 512 Mo.
# 16 Mpx suffisent largement pour une bannière de 2400 × 240 ; 4 Mpx par image animée aussi (par exemple 3000 × 1000).
MAX_SOURCE_PIXELS = 16_000_000
MAX_ANIMATED_FRAME_PIXELS = 4_000_000  # par image : on garde un seul cadre en mémoire à la fois, mais il reste décompressé
PROCESSING_WAIT_SECONDS = 20  # attente maximale du tour quand une autre image est en cours de traitement
MAX_VARIANT_BYTES = 200 * 1024
MAX_ANIMATED_BYTES = {"desktop": 900 * 1024, "mobile": 450 * 1024}
MAX_SOURCE_FRAMES = 400
MAX_KEPT_FRAMES = 50  # au-delà, on répartit : même durée totale, moins d'images
DEFAULT_FRAME_MS = 100  # un GIF sans durée (ou ≤ 10 ms) tourne à 100 ms dans les navigateurs
ALLOWED_FORMATS = {"PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF", "MPO", "AVIF"}  # MPO : certains appareils photo de téléphone
ANIMATABLE_FORMATS = {"PNG", "WEBP", "GIF", "AVIF"}  # un MPO ou un TIFF à plusieurs vues reste une image fixe


class BannerImageError(ValueError):
    """Message affichable tel quel à l'administrateur."""


def _flatten(image):
    # Fond blanc sous la transparence. Image fixe : sur une image animée, c'est le cadre courant (le premier pour l'image de repli).
    image = ImageOps.exif_transpose(image)
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        base = Image.new("RGB", rgba.size, (255, 255, 255))
        base.paste(rgba, mask=rgba.split()[-1])
        return base
    return image.convert("RGB")


def _crop(image, ratio, focus_x, focus_y):
    """Recadre au rapport largeur/hauteur voulu (10 pour l'ordinateur, 3 pour le mobile), autour du point de cadrage."""
    width, height = image.size
    target_height = width / ratio
    if height >= target_height:
        rows = max(1, round(target_height))
        top = round((height - rows) * focus_y)
        return image.crop((0, top, width, top + rows))
    columns = max(1, round(height * ratio))
    left = round((width - columns) * focus_x)
    return image.crop((left, 0, left + columns, height))


def _fit(name, available_width):
    """Taille d'une variante animée : jamais agrandie, largeur multiple du rapport pour que la hauteur reste entière."""
    ratio = RATIOS[name]
    width = min(SIZES[name][0], available_width)
    width = max(ratio, width - width % ratio)
    return width, width // ratio


def _encode(image):
    """WebP sous 200 Ko : on baisse la qualité, puis les dimensions. Une image très détaillée est allégée, jamais refusée."""
    data = b""
    for shrink in (1, 0.8, 0.64, 0.5):
        candidate = image if shrink == 1 else image.resize((max(1, round(image.width * shrink)), max(1, round(image.height * shrink))), Image.LANCZOS)
        for quality in (82, 72, 62, 52, 42, 32):
            buffer = BytesIO()
            candidate.save(buffer, "WEBP", quality=quality, method=4)
            data = buffer.getvalue()
            if len(data) <= MAX_VARIANT_BYTES:
                return data
    return data


def _is_animated(image):
    return image.format in ANIMATABLE_FORMATS and bool(getattr(image, "is_animated", False)) and getattr(image, "n_frames", 1) > 1


def _frame_ms(image):
    raw = image.info.get("duration")
    return int(raw) if isinstance(raw, (int, float)) and raw > 10 else DEFAULT_FRAME_MS


def _halve(frames, durations):
    """Une image sur deux, en additionnant les durées : même rythme, moitié moins de poids."""
    kept = frames[::2]
    merged = [durations[index] + (durations[index + 1] if index + 1 < len(durations) else 0) for index in range(0, len(durations), 2)]
    return kept, merged


def _encode_animated(frames, durations, limit):
    for level in range(3):
        for quality in (70, 52, 38):
            buffer = BytesIO()
            frames[0].save(buffer, "WEBP", save_all=True, append_images=frames[1:], duration=durations, loop=0, quality=quality, method=3)
            if buffer.tell() <= limit:
                return buffer.getvalue()
        if level == 2 or len(frames) < 8:
            break
        frames, durations = _halve(frames, durations)
    return None


def _animated_variants(image, names, focus_x, focus_y):
    """{variante: WebP animé} pour les variantes demandées, ou None si l'animation ne tient pas dans le poids autorisé."""
    count = image.n_frames
    if count > MAX_SOURCE_FRAMES or image.width * image.height > MAX_ANIMATED_FRAME_PIXELS:
        return None  # trop longue ou trop grande pour la mémoire du serveur : l'appelant publie l'image fixe et le dit
    keep = {int(index * count / MAX_KEPT_FRAMES) for index in range(MAX_KEPT_FRAMES)} if count > MAX_KEPT_FRAMES else set(range(count))
    frames, durations, sizes = {name: [] for name in names}, [], None
    for index in range(count):
        image.seek(index)
        duration = _frame_ms(image)
        if index not in keep:
            durations[-1] += duration  # la durée totale de la boucle est conservée
            continue
        flat = _flatten(image)
        crops = {name: _crop(flat, RATIOS[name], focus_x, focus_y) for name in names}
        if sizes is None:
            sizes = {name: _fit(name, crops[name].width) for name in names}
        for name in names:
            frames[name].append(crops[name].resize(sizes[name], Image.LANCZOS))
        durations.append(duration)
    built = {}
    for name in names:
        data = _encode_animated(frames[name], list(durations), MAX_ANIMATED_BYTES[name])
        if data is None:
            return None
        built[name] = data
    return built


def still_frame(data):
    """Première image d'une variante (WebP fixe) : pour les personnes qui demandent moins d'animations."""
    with Image.open(BytesIO(data)) as image:
        image.seek(0)
        buffer = BytesIO()
        image.convert("RGB").save(buffer, "WEBP", quality=80, method=4)
        return buffer.getvalue()


# Une seule image à la fois par processus : deux envois simultanés ne s'additionnent plus en mémoire (audit A21).
_PROCESSING_LOCK = threading.Lock()


def build_variants(data, mobile_data, focus_x=0.5, focus_y=0.5):
    """Retourne {"desktop": bytes, "mobile": bytes, "animated": bool, "notice": str}. Lève BannerImageError avec un message clair.

    `data` donne la variante ordinateur (10:1, recadrée autour du point de cadrage), `mobile_data` la variante mobile (3:1, recadrée au centre).
    Les images sont traitées une par une : si une autre est en cours, on attend son tour (PROCESSING_WAIT_SECONDS au plus)."""
    if not _PROCESSING_LOCK.acquire(timeout=PROCESSING_WAIT_SECONDS):
        raise BannerImageError("Un autre envoi d'image est en cours de traitement : réessayez dans un instant.")
    try:
        return _build_variants(data, mobile_data, focus_x, focus_y)
    finally:
        _PROCESSING_LOCK.release()


def _open(data):
    """Vérifie et ouvre une image envoyée : (image chargée, animée ?)."""
    if not data:
        raise BannerImageError("Importez une image.")
    if len(data) > MAX_SOURCE_BYTES:
        raise BannerImageError("Image trop lourde (5 Mo au plus).")
    try:
        image = Image.open(BytesIO(data))
        if image.format not in ALLOWED_FORMATS:
            raise BannerImageError("Ce fichier n'est pas une image lisible : essayez en PNG ou JPG.")
        if image.width * image.height > MAX_SOURCE_PIXELS:
            raise BannerImageError("Image trop grande en pixels : 16 millions de pixels au plus (par exemple 5000 × 3000).")
        animated = _is_animated(image)
        image.seek(0)
        image.load()
    except BannerImageError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, EOFError):
        raise BannerImageError("Image illisible : essayez en PNG ou JPG.")
    return image, animated


def _render(image, animated, names, focus_x, focus_y):
    """Génère les variantes `names` à partir d'une image ouverte : ({variante: bytes}, animée ?, message). Aucune taille ni proportion n'est refusée."""
    lead = names[0]  # la taille conseillée qui sert au message
    notices = []
    recommended = (MIN_ANIMATED if animated else MIN_STILL)[lead]
    if image.width < recommended[0] or image.height < recommended[1]:
        notices.append(f"Image plus petite que conseillé ({IDEAL[lead]} px) : elle peut paraître floue.")
    if animated:
        try:
            built = _animated_variants(image, names, focus_x, focus_y)
        except (OSError, ValueError, EOFError):
            raise BannerImageError("Image animée illisible : essayez un autre GIF, ou une image fixe.")
        if built is not None:
            return built, True, " ".join(notices)
        notices.append("Cette image animée est trop lourde (ou trop grande, ou trop longue) pour rester animée : son image fixe a été publiée. Réduisez sa durée, ses couleurs ou sa taille pour garder l’animation.")
        image.seek(0)
    image = _flatten(image)
    built = {name: _encode(_crop(image, RATIOS[name], focus_x, focus_y).resize(SIZES[name], Image.LANCZOS)) for name in names}
    return built, False, " ".join(notices)


def _build_variants(data, mobile_data, focus_x=0.5, focus_y=0.5):
    focus_x = min(1.0, max(0.0, float(focus_x)))
    focus_y = min(1.0, max(0.0, float(focus_y)))
    try:
        image, animated = _open(data)
        desktop, desktop_animated, desktop_notice = _render(image, animated, ("desktop",), focus_x, focus_y)
        image.close()  # une seule image décompressée en mémoire à la fois (audit A21)
    except BannerImageError as error:
        raise BannerImageError(f"Image ordinateur : {error}")
    try:
        second, second_animated = _open(mobile_data)
        mobile, mobile_animated, mobile_notice = _render(second, second_animated, ("mobile",), 0.5, 0.5)
    except BannerImageError as error:
        raise BannerImageError(f"Image mobile : {error}")
    return {**desktop, **mobile, "animated": desktop_animated or mobile_animated, "notice": " ".join(part for part in (desktop_notice, mobile_notice) if part)}
