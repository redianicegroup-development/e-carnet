/* Préparation d'une image de bannière dans le navigateur, avant l'envoi.
   L'hébergeur limite une requête à 4,5 Mo : deux images brutes les dépassent facilement et l'envoi est alors coupé sans message.
   On réduit à la taille utile et on convertit en WebP. Les images animées partent telles quelles : un canevas n'en garderait qu'une seule vue. */

/** Poids total des deux images envoyées, un peu sous la limite d'hébergement (champs et enveloppe compris). */
export const UPLOAD_BUDGET_BYTES = 4 * 1024 * 1024;
const FILE_BUDGET_BYTES = UPLOAD_BUDGET_BYTES / 2;
const MAX_SIDE = 4096;
const MAX_PIXELS = 8_000_000;
const SENDABLE = ["image/png", "image/jpeg", "image/webp"];

/** Dimensions à envoyer : assez pour que la zone recadrée au rapport `ratio` atteigne `targetWidth`, sans plus. Seul un dessin vectoriel (SVG) est agrandi. */
export function uploadSize(width: number, height: number, ratio: number, targetWidth: number, vector = false): { width: number; height: number } {
  const cropWidth = Math.min(width, height * ratio);
  let scale = targetWidth / cropWidth;
  if (!vector) scale = Math.min(1, scale);
  scale = Math.min(scale, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function isAnimatedImage(file: Blob): Promise<boolean> {
  if (file.type === "image/gif") return true;
  if (file.type !== "image/webp" && file.type !== "image/png") return false;
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  let text = "";
  for (const byte of head) text += String.fromCharCode(byte);
  return text.includes(file.type === "image/webp" ? "ANIM" : "acTL");
}

function decode(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image illisible")); };
    image.src = url;
  });
}

/** Le fichier à envoyer. En cas de doute (format que le navigateur ne lit pas), l'original part et le serveur répond clairement. */
export async function prepareBannerImage(file: File, ratio: number, targetWidth: number): Promise<File> {
  if (await isAnimatedImage(file)) return file;
  let image: HTMLImageElement;
  try { image = await decode(file); } catch { return file; }
  if (!image.naturalWidth || !image.naturalHeight) return file;
  let { width, height } = uploadSize(image.naturalWidth, image.naturalHeight, ratio, targetWidth, file.type === "image/svg+xml");
  const untouched = width === image.naturalWidth && height === image.naturalHeight;
  if (untouched && SENDABLE.includes(file.type) && file.size <= FILE_BUDGET_BYTES) return file; // déjà légère : aucune perte de qualité
  const canvas = document.createElement("canvas");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", attempt ? 0.82 : 0.92));
    if (!blob) return file;
    if (blob.size <= FILE_BUDGET_BYTES) return new File([blob], `${file.name.replace(/\.[^.]*$/, "")}.${blob.type === "image/webp" ? "webp" : "png"}`, { type: blob.type });
    width = Math.max(1, Math.round(width * 0.75)); height = Math.max(1, Math.round(height * 0.75));
  }
  return file;
}
