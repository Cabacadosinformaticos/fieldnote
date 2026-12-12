// Portuguese (PT-PT) copy for gallery picking and the Open-Meteo weather privacy notice.
const gallery = {
  'gallery.choose': 'Escolher da galeria',
  'gallery.videoSelected': 'Vídeo escolhido da galeria',
  'gallery.error.unsupported': 'Este formato de ficheiro não é aceite.',
  'gallery.error.tooLarge': 'O ficheiro é maior do que o limite permitido para esta atividade.',
  'gallery.error.invalid': 'Não foi possível ler este ficheiro. Escolha outro.',
  'warning.weatherPrivacy':
    'A aplicação consulta o Open-Meteo com a posição arredondada (cerca de 1 km) para guardar o tempo no momento do registo; o serviço não recebe o seu nome nem qualquer identificador.',
} as const;

export type DailyGalleryKey = keyof typeof gallery;

/** Returns a localized gallery or weather privacy string by key. */
export function tg(key: DailyGalleryKey): string {
  return gallery[key];
}
