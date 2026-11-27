declare module 'node:path' {
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
  export const sep: string
  export function dirname(path: string): string
  export function basename(path: string): string
}
