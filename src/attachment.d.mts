export const attachmentChunkSize: number
export const attachmentLimit: number
export function rasterMime(name: string): string
export function attachmentPath(url: string): string
export function attachmentMarkdown(input: { name: string; url: string; image: boolean }): string
