const drawing = {
  'alt': 'Desenho de {alias}',
  'overPhotoAlt': 'Desenho sobre a foto de {alias}',
  'photoAlt': 'Fotografia de {alias}',
} as const

type DrawingKey = keyof typeof drawing

export function t(key: DrawingKey, values: { alias: string }): string {
  return drawing[key].replace('{alias}', values.alias)
}
