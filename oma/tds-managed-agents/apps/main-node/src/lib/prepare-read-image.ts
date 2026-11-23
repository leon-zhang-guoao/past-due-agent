import sharp from "sharp";

export async function prepareReadImage(data: string): Promise<{ data: string; mediaType: string }> {
  try {
    const image = sharp(Buffer.from(data, "base64"), { limitInputPixels: 40_000_000 });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) > 1) {
      throw new Error("Read a still frame to inspect an animated image.");
    }
    const bytes = await image.rotate().resize({
      width: 1536,
      height: 1536,
      fit: "inside",
      withoutEnlargement: true,
    }).webp({ quality: 85 }).toBuffer();
    return { data: bytes.toString("base64"), mediaType: "image/webp" };
  } catch {
    throw new Error("Could not prepare the image. Read a smaller, valid still image.");
  }
}
