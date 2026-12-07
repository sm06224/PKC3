/**
 * 🔴 **季節の演出**(#2170 段 2)── 追記欄のカードに重ねる季節の演出を選ぶ。既定は「自動(季節に合わせる)」。
 * ⚠ 追記欄の `演出を隠す ×` と**同じ 1 つ**(`appAppendSeason`)を読み書きする ── どちらで変えても
 *   もう片方に映る(演出は `repaintAppendSeasons` で、この列は `sync` で)。
 * ⚠ 字は「何が起きるか」で書く。説明は hover に置く。
 */
import { APPEND_SEASON_CHOICES } from '@features/append-season';
import { buildChoiceRow, syncChoiceRow } from '../choice-buttons';
import type { AppendSeasonStore } from '../append-season-setting';
import type { SettingsSection } from './section';

export const APPEND_SEASON_SELECT_FIELD = 'append-season-select';
export const APPEND_SEASON_VALUE_ATTR = 'data-pkc-append-season-value';

export function createAppendSeasonSection(region: HTMLElement, store: AppendSeasonStore): SettingsSection {
  return {
    id: 'append-season',
    group: 'display',
    build(): Node[] {
      const dt = document.createElement('dt');
      dt.textContent = '季節の演出';
      const dd = document.createElement('dd');
      const row = buildChoiceRow({
        field: APPEND_SEASON_SELECT_FIELD,
        ariaLabel: '季節の演出',
        action: 'set-append-season',
        dataAttr: APPEND_SEASON_VALUE_ATTR,
        choices: APPEND_SEASON_CHOICES.map((c) => ({ id: c.id, label: c.label })),
        currentId: '', // render 末尾の sync が必ず映す
      });
      row.title =
        '追記欄のカードの上に、季節の小さな演出を重ねます(操作のじゃまはしません)。' +
        '自動にすると 3〜5 月は桜、6 月は雨、7〜8 月はほたる、9〜11 月は落ち葉、12〜2 月は雪になります。' +
        '動きを減らす設定の端末・裏のタブ・編集中は止まります。追記欄の「演出を隠す」でもオフにできます。この端末だけの設定です。';
      // 選択肢ごとの説明は hover に
      for (const btn of row.querySelectorAll<HTMLButtonElement>(`[${APPEND_SEASON_VALUE_ATTR}]`)) {
        const hint = APPEND_SEASON_CHOICES.find((c) => c.id === btn.getAttribute(APPEND_SEASON_VALUE_ATTR))?.hint;
        if (hint !== undefined) btn.title = hint;
      }
      dd.append(row);
      return [dt, dd];
    },
    sync(): void {
      syncChoiceRow(region, APPEND_SEASON_SELECT_FIELD, APPEND_SEASON_VALUE_ATTR, store.setting());
    },
  };
}
