// Read-only mobile preview of a multiple-choice activity's options inside ActivityEditPage.
import { t } from '../../i18n/activities'

// Uses role="radiogroup" and decorative radio circles so screen readers still get structure without interactive state.
export default function ChoicePreview({ choices }: { choices: string[] }) {
  return (
    <div className="ac-choice-preview" role="radiogroup" aria-label={t('edit.choice.previewAria')}>
      {choices.map((choice, index) => (
        <div
          className="ac-choice-preview-option"
          key={`${index}-${choice}`}
          role="radio"
          aria-checked={false}
        >
          <span className="ac-choice-radio" aria-hidden="true" />
          <span>{choice.trim() || t('edit.choice.emptyOption')}</span>
        </div>
      ))}
    </div>
  )
}
