// Renders study consent either from researcher-authored markdown-lite text or structured card fields.

import { StyleSheet, Text, View } from 'react-native';

import type { components } from '@/api/schema';
import { tj } from '@/i18n/tj';
import { tm } from '@/i18n/tm';
import { colors, fonts, radii, spacing } from '@/theme';

import {
  formatEntryTypes,
  formatPeriod,
  formatRequestsPerDay,
  formatTeam,
  type TeamMemberLike,
} from './format';

type Study = components['schemas']['StudyCardOut'];

/**
 * The join flow has the whole study card; the read-only consent view and offline cache only keep
 * what is stored locally, so optional card fields are omitted when missing.
 */
export type ConsentStudy = Pick<Study, 'title' | 'description' | 'consent_text'> & {
  team: TeamMemberLike[];
} & Partial<
    Pick<
      Study,
      | 'starts_on'
      | 'ends_on'
      | 'requests_per_day'
      | 'expected_minutes_per_day'
      | 'entry_types'
      | 'captures_location'
    >
  >;

export type ConsentBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullets'; items: string[] };

type ConsentTextProps = {
  study: ConsentStudy | null | undefined;
};

/**
 * Splits team-written consent text into headings, bullet lists and paragraphs without pulling in
 * a markdown parser. Only `# `, `## ` and `- ` at line start are special; everything else stays
 * plain text.
 *
 * // Examples:
 * // parseConsentBlocks('# Objetivo\n\nTexto.') -> [{ kind: 'heading', text: 'Objetivo' }, { kind: 'paragraph', text: 'Texto.' }]
 * // parseConsentBlocks('## Dados\n- Fotos\n- Texto') -> [{ kind: 'heading', text: 'Dados' }, { kind: 'bullets', items: ['Fotos', 'Texto'] }]
 * // parseConsentBlocks('Linha 1\nLinha 2\n\nLinha 3') -> [{ kind: 'paragraph', text: 'Linha 1\nLinha 2' }, { kind: 'paragraph', text: 'Linha 3' }]
 */
export function parseConsentBlocks(text: string): ConsentBlock[] {
  const blocks: ConsentBlock[] = [];
  let paragraphLines: string[] = [];
  let bulletItems: string[] = [];

  // Intentionally only handles #, ## and -; full markdown would let studies inject unexpected formatting.
  // Flush any open block before switching kinds so headings, paragraphs, and bullets never merge.
  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paragraphLines.join('\n') });
      paragraphLines = [];
    }
  };

  const flushBullets = () => {
    if (bulletItems.length > 0) {
      blocks.push({ kind: 'bullets', items: bulletItems });
      bulletItems = [];
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      flushBullets();
      continue;
    }

    if (line.startsWith('## ') || line.startsWith('# ')) {
      flushParagraph();
      flushBullets();
      const heading = line.replace(/^##?\s+/, '').trim();
      if (heading) {
        blocks.push({ kind: 'heading', text: heading });
      }
      continue;
    }

    if (line.startsWith('- ')) {
      flushParagraph();
      const item = line.slice(2).trim();
      if (item) {
        bulletItems.push(item);
      }
      continue;
    }

    flushBullets();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushBullets();

  return blocks;
}

/**
 * Consent body shared by the join step and the read-only accepted-consent screen (FR-03).
 * Join screens add the acceptance sentence themselves so read-only views never show it.
 */
export function ConsentText({ study }: ConsentTextProps) {
  // sem estudo carregado não há texto de consentimento para mostrar
  if (!study) {
    return null;
  }

  const stored = study.consent_text?.trim();

  if (stored) {
    const blocks = parseConsentBlocks(stored);
    return (
      <View style={styles.container}>
        {blocks.map((block, index) => {
          if (block.kind === 'heading') {
            return (
              <Text key={index} style={styles.heading}>
                {block.text}
              </Text>
            );
          }

          if (block.kind === 'bullets') {
            return (
              <View key={index} style={styles.bulletList}>
                {block.items.map((item, itemIndex) => (
                  <View key={itemIndex} style={styles.bulletRow}>
                    <Text style={styles.bulletMark}>•</Text>
                    <Text style={styles.bulletText}>{item}</Text>
                  </View>
                ))}
              </View>
            );
          }

          return (
            <Text key={index} style={styles.paragraph}>
              {block.text}
            </Text>
          );
        })}
      </View>
    );
  }

  // Fallback structured view built from study card metadata when no custom consent_text was set.
  const requestsPerDay = study.requests_per_day;
  const expectedMinutes = study.expected_minutes_per_day;
  const entryTypes = study.entry_types;
  const capturesLocation = study.captures_location;
  const hasRequests =
    requestsPerDay !== undefined || entryTypes !== undefined;

  return (
    <View style={styles.container}>
      <View style={styles.provisional}>
        <Text style={styles.provisionalText}>
          {tj('consent.fallback.provisional')}
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>{tj('consent.objective.title')}</Text>
        <Text style={styles.paragraph}>
          {study.description ?? tj('consent.fallback.aboutBody', { title: study.title })}
        </Text>
        <Text style={styles.paragraph}>
          {tj('consent.fallback.period', {
            period: formatPeriod(study.starts_on, study.ends_on),
          })}
        </Text>
      </View>

      {hasRequests ? (
        <View style={styles.section}>
          <Text style={styles.heading}>{tj('consent.requests.title')}</Text>
          {requestsPerDay !== undefined && expectedMinutes !== undefined ? (
            <Text style={styles.paragraph}>
              {`${formatRequestsPerDay(requestsPerDay, expectedMinutes)}.`}
            </Text>
          ) : null}
          {entryTypes !== undefined ? (
            <Text style={styles.paragraph}>
              {tj('consent.fallback.recorded', {
                types: formatEntryTypes(entryTypes, false),
              })}
            </Text>
          ) : null}
        </View>
      ) : null}

      {capturesLocation !== undefined ? (
        <View style={styles.section}>
          <Text style={styles.heading}>{tj('consent.location.title')}</Text>
          <Text style={styles.paragraph}>
            {capturesLocation
              ? tj('consent.fallback.locationYes')
              : tj('consent.fallback.locationNo')}
          </Text>
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.heading}>
          {tj('consent.fallback.recordingTitle')}
        </Text>
        <Text style={styles.paragraph}>
          {tj('consent.fallback.recordingBody')}
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>
          {tj('consent.fallback.approvalTitle')}
        </Text>
        <Text style={styles.paragraph}>
          {tj('consent.fallback.approvalBody')}
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>
          {tj('consent.fallback.deviceAccountTitle')}
        </Text>
        <Text style={styles.paragraph}>{tm('privacy.collectP3')}</Text>
        <Text style={styles.paragraph}>{tm('privacy.accountP1')}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>{tj('consent.fallback.eraseTitle')}</Text>
        <Text style={styles.paragraph}>{tm('privacy.eraseP1')}</Text>
        <Text style={styles.paragraph}>{tm('privacy.eraseP2')}</Text>
        <Text style={styles.paragraph}>{tm('privacy.eraseP3')}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>{tj('consent.contact.title')}</Text>
        <Text style={styles.paragraph}>
          {tj('consent.fallback.team', { team: formatTeam(study.team) })}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 18,
  },
  provisional: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.primarySoft,
  },
  provisionalText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primaryDark,
  },
  section: {
    gap: 10,
  },
  heading: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.09,
    color: colors.text,
  },
  paragraph: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  bulletList: {
    gap: 8,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingLeft: 2,
  },
  bulletMark: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  bulletText: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
});
