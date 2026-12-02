export function articlePreview(text: string) {
  const characters = Array.from(text);
  if (characters.length <= 220) return { text, truncated: false };
  return { text: `${characters.slice(0, 220).join("").trimEnd()}…`, truncated: true };
}
