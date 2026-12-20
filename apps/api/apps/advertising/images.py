"""Une image source, deux variantes générées côté serveur, en WebP.

- Ordinateur : bandeau fin 7:1 (2100×300).
- Mobile : 3:1 (750×250), tirée de la même image (recadrée) ou d'une seconde image facultative (« image_mobile »).

Une image animée (GIF, WebP ou PNG animé) garde son animation : les variantes sont alors des WebP animés (boucle infinie), bien plus légers que le GIF
d'origine, avec un poids plafonné (900 Ko ordinateur, 450 Ko mobile). Si l'animation ne tient pas dans ce poids même en allégeant (qualité, puis une image sur
deux), l'image fixe (première image) est publiée et un message le dit clairement à l'administrateur."""
import threading
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

SIZES = {"desktop": (2100, 300), "mobile": (750, 250)}
RATIOS = {"desktop": 7, "mobile": 3}  # largeur / hauteur
IDEAL = {"desktop": "2100 × 300", "mobile": "750 × 250"}
# Minimum de la source : image fixe, puis image animée (les GIF publicitaires sont souvent plus petits qu'une photo).
MIN_STILL = {"desktop": (1400, 200), "mobile": (600, 200)}
MIN_ANIMATED = {"desktop": (700, 100), "mobile": (450, 150)}
MAX_SOURCE_BYTES = 5 * 1024 * 1024
# Audit A21 : à 40 Mpx un PNG faisait monter la mémoire de 336 Mo et un GIF de 7,8 Mpx × 400 images en prenait 289 Mo, sur une instance de 512 Mo.
# 16 Mpx suffisent largement pour une bannière de 2100 × 300 ; 4 Mpx par image animée aussi (par exemple 3000 × 1000).
MAX_SOURCE_PIXELS = 16_000_000
MAX_ANIMATED_FRAME_PIXELS = 4_000_000  # par image : on garde un seul cadre en mémoire à la fois, mais il reste décompressé
PROCESSING_WAIT_SECONDS = 20  # attente maximale du tour quand une autre image est en cours de traitement
MAX_VARIANT_BYTES = 200 * 1024
MAX_ANIMATED_BYTES = {"desktop": 900 * 1024, "mobile": 450 * 1024}
MAX_SOURCE_FRAMES = 400
MAX_KEPT_FRAMES = 50  # au-delà, on répartit : même durée totale, moins d'images
DEFAULT_FRAME_MS = 100  # un GIF sans durée (ou ≤ 10 ms) tourne à 100 ms dans les navigateurs
ALLOWED_FORMATS = {"PNG", "JPEG", "WEBP", "GIF"}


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
    """Recadre au rapport largeur/hauteur voulu (7 pour l'ordinateur, 3 pour le mobile), autour du point de cadrage."""
    width, height = image.size
    target_height = width / ratio
    if height >= target_height:
        top = round((height - target_height) * focus_y)
        return image.crop((0, top, width, top + round(target_height)))
    target_width = height * ratio
    left = round((width - target_width) * focus_x)
    return image.crop((left, 0, left + round(target_width), height))


def _fit(name, available_width):
    """Taille d'une variante animée : jamais agrandie, largeur multiple du rapport pour que la hauteur reste entière."""
    ratio = RATIOS[name]
    width = min(SIZES[name][0], available_width)
    width -= width % ratio
    return width, width // ratio


def _encode(image):
    for quality in (82, 72, 62, 52, 42):
        buffer = BytesIO()
        image.save(buffer, "WEBP", quality=quality, method=4)
        if buffer.tell() <= MAX_VARIANT_BYTES:
            return buffer.getvalue()
    raise BannerImageError("Image trop détaillée pour tenir en 200 Ko : simplifiez-la ou réduisez ses détails.")


def _is_animated(image):
    return bool(getattr(image, "is_animated", False)) and getattr(image, "n_frames", 1) > 1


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
    if count > MAX_SOURCE_FRAMES:
        raise BannerImageError(f"Image animée trop longue : {MAX_SOURCE_FRAMES} images au plus.")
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


def build_variants(data, focus_x=0.5, focus_y=0.5, mobile_data=None):
    """Retourne {"desktop": bytes, "mobile": bytes, "animated": bool, "notice": str}. Lève BannerImageError avec un message clair.

    `data` donne la variante ordinateur (7:1) et, sans `mobile_data`, la variante mobile (3:1, recadrée avec le même point de cadrage).
    `mobile_data` (facultatif) est une seconde image, recadrée au centre en 3:1, qui donne la variante mobile.
    Les images sont traitées une par une : si une autre est en cours, on attend son tour (PROCESSING_WAIT_SECONDS au plus)."""
    if not _PROCESSING_LOCK.acquire(timeout=PROCESSING_WAIT_SECONDS):
        raise BannerImageError("Un autre envoi d'image est en cours de traitement : réessayez dans un instant.")
    try:
        return _build_variants(data, focus_x, focus_y, mobile_data)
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
            raise BannerImageError("Format non pris en charge : PNG, JPG, WebP ou GIF.")
        if image.width * image.height > MAX_SOURCE_PIXELS:
            raise BannerImageError("Image trop grande en pixels : 16 millions de pixels au plus (par exemple 5000 × 3000).")
        animated = _is_animated(image)
        if animated and image.width * image.height > MAX_ANIMATED_FRAME_PIXELS:
            raise BannerImageError("Image animée trop grande en pixels : réduisez-la (4 millions de pixels par image au plus, par exemple 3000 × 1000).")
        image.seek(0)
        image.load()
    except BannerImageError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, EOFError):
        raise BannerImageError("Image illisible : importez un PNG, JPG, WebP ou GIF valide.")
    return image, animated


def _render(image, animated, names, focus_x, focus_y):
    """Génère les variantes `names` à partir d'une image ouverte : ({variante: bytes}, animée ?, message)."""
    lead = names[0]  # le minimum exigé est celui de la première variante (l'ordinateur, plus exigeant, quand les deux sortent de la même image)
    notice = ""
    too_heavy = False
    if animated:
        min_width, min_height = MIN_ANIMATED[lead]
        if image.width < min_width or image.height < min_height:
            raise BannerImageError(f"Image animée trop petite : {min_width} × {min_height} px au minimum (idéal : {IDEAL[lead]}).")
        try:
            built = _animated_variants(image, names, focus_x, focus_y)
        except (OSError, ValueError, EOFError):
            raise BannerImageError("Image animée illisible : importez un GIF, WebP ou PNG animé valide.")
        if built is not None:
            return built, True, ""
        too_heavy = True
        notice = "Cette image animée est trop lourde pour rester animée (900 Ko au plus sur ordinateur, 450 Ko sur mobile) : son image fixe a été publiée. Réduisez sa durée, ses couleurs ou sa taille pour garder l’animation."
        image.seek(0)
    image = _flatten(image)
    min_width, min_height = MIN_STILL[lead]
    if image.width < min_width or image.height < min_height:
        if too_heavy:
            raise BannerImageError("Cette image animée est trop lourde pour rester animée (900 Ko au plus) et trop petite pour être publiée en image fixe : réduisez sa durée ou ses couleurs.")
        raise BannerImageError(f"Image trop petite : {min_width} × {min_height} px au minimum (idéal : {IDEAL[lead]}).")
    built = {name: _encode(_crop(image, RATIOS[name], focus_x, focus_y).resize(SIZES[name], Image.LANCZOS)) for name in names}
    return built, False, notice


def _build_variants(data, focus_x=0.5, focus_y=0.5, mobile_data=None):
    focus_x = min(1.0, max(0.0, float(focus_x)))
    focus_y = min(1.0, max(0.0, float(focus_y)))
    image, animated = _open(data)
    if not mobile_data:
        built, is_animated, notice = _render(image, animated, ("desktop", "mobile"), focus_x, focus_y)
        return {**built, "animated": is_animated, "notice": notice}
    desktop, desktop_animated, desktop_notice = _render(image, animated, ("desktop",), focus_x, focus_y)
    image.close()  # une seule image décompressée en mémoire à la fois (audit A21)
    try:
        second, second_animated = _open(mobile_data)
        mobile, mobile_animated, mobile_notice = _render(second, second_animated, ("mobile",), 0.5, 0.5)
    except BannerImageError as error:
        raise BannerImageError(f"Image mobile : {error}")
    return {**desktop, **mobile, "animated": desktop_animated or mobile_animated, "notice": " ".join(part for part in (desktop_notice, mobile_notice) if part)}
