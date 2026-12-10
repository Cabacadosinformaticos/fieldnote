import { t } from '../../i18n/activities'

type ChoiceEditorProps = {
  choices: string[]
  onChange: (choices: string[]) => void
}

export default function ChoiceEditor({ choices, onChange }: ChoiceEditorProps) {
  const normalized = choices.map((choice) => choice.trim().toLowerCase())

  function update(index: number, value: string) {
    onChange(choices.map((choice, item) => (item === index ? value : choice)))
  }

  function move(index: number, offset: -1 | 1) {
    const target = index + offset
    if (target < 0 || target >= choices.length) {
      return
    }
    const reordered = [...choices]
    const current = reordered[index]
    reordered[index] = reordered[target]
    reordered[target] = current
    onChange(reordered)
  }

  return (
    <div className="ac-choice-editor">
      {choices.map((choice, index) => {
        const duplicate =
          normalized[index] !== '' && normalized.indexOf(normalized[index]) !== index
        const error = !choice.trim()
          ? t('edit.choice.empty')
          : duplicate
            ? t('edit.choice.duplicate')
            : choice.trim().length > 80
              ? t('edit.choice.length')
              : ''
        const id = `choice-option-${index}`

        return (
          <div className="ac-choice-field" key={`${index}-${choices.length}`}>
            <label className="ac-label" htmlFor={id}>
              {t('edit.choice.option', { number: index + 1 })}
            </label>
            <div className="ac-choice-input-row">
              <input
                id={id}
                className="ac-input"
                maxLength={80}
                value={choice}
                aria-invalid={Boolean(error)}
                aria-describedby={`${id}-count${error ? ` ${id}-error` : ''}`}
                onChange={(event) => update(index, event.target.value)}
              />
              <div className="ac-choice-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.choice.moveUp', { number: index + 1 })}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.choice.moveDown', { number: index + 1 })}
                  disabled={index === choices.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={choices.length <= 2}
                  onClick={() => onChange(choices.filter((_, item) => item !== index))}
                >
                  {t('edit.choice.remove')}
                </button>
              </div>
            </div>
            <span className="ac-choice-count" id={`${id}-count`}>
              {t('edit.choice.characterCount', { count: choice.length })}
            </span>
            {error ? (
              <span className="ac-choice-error" id={`${id}-error`} role="alert">
                {error}
              </span>
            ) : null}
          </div>
        )
      })}

      {choices.length < 2 ? (
        <p className="ac-choice-error" role="alert">{t('edit.choice.min')}</p>
      ) : null}
      <button
        type="button"
        className="btn ac-choice-add"
        disabled={choices.length >= 12}
        onClick={() => onChange([...choices, ''])}
      >
        {t('edit.choice.add')}
      </button>
    </div>
  )
}
