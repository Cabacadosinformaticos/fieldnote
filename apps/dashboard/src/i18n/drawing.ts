// pt-PT alt-text strings for participant drawings, kept separate from entries.ts
// so the drawing viewer component has no heavy dictionary dependency.

const drawing = {
  'alt': 'Desenho de {alias}',
  'overPhotoAlt': 'Desenho sobre a foto de {alias}',
  'photoAlt': 'Fotografia de {alias}',
} as const

type DrawingKey = keyof typeof drawing

// Substitute the participant pseudonym into a drawing alt-text template.
export function t(key: DrawingKey, values: { alias: string }): string {
  return drawing[key].replace('{alias}', values.alias)
}
