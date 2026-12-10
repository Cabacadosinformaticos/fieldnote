import { t } from '../../i18n/activities'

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
