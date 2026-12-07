/**
 * 🔴 **追記欄の季節の演出の設定**の保存(#2170 段 2)。既定は「自動(季節に合わせる)」。
 *
 * ⚠ **flag ではない**(正規設定)。**container に入れない**(ノートのデータではなく、この端末の見え方の好み)。
 * ⚠ **端末ごとの設定**: 設定ファイルで運ばない(`settings-file.ts` の `SKIPPED_KEYS` に理由つきで載せる)。
 * 🔴 `?.` で読まない ── `storage` が `null` のとき `?.` は例外を投げず `undefined` を返すので、
 *   `catch` の控えへ 1 度も入らない(CLAUDE.md §7。`tests/adapter/store-fallback.test.ts` が見張る)。
 * 🔑 値の検証と既定は `features/append-season.ts` の `parseAppendSeasonSetting` 1 か所。
 */
import { APPEND_SEASON_DEFAULT, parseAppendSeasonSetting, type AppendSeasonSetting } from '@features/append-season';

export const APPEND_SEASON_KEY = 'pkc3.append-season';

function readStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // 使えない環境でも落ちない
  }
}

export class AppendSeasonStore {
  /** 保存が読めない環境の控え(この session では効いている)。 */
  private fallback: AppendSeasonSetting = APPEND_SEASON_DEFAULT;

  /** 🔴 直近の書き込みが失敗したか(容量不足など)。真の間は読みも控えを返す。 */
  private saveFailed = false;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = readStorage(),
  ) {}

  /** ⚠ **読むたびに保存を見る**(別のタブの変更に追随する。他の設定と同じ理由)。 */
  setting(): AppendSeasonSetting {
    // 🔴 保存が無い環境では控えを読む(`?.` では `catch` に入らない)
    if (this.storage === null || this.saveFailed) return this.fallback;
    try {
      return parseAppendSeasonSetting(this.storage.getItem(APPEND_SEASON_KEY));
    } catch {
      return this.fallback;
    }
  }

  setSetting(value: AppendSeasonSetting): void {
    const v = parseAppendSeasonSetting(value);
    this.fallback = v;
    this.saveFailed = false;
    try {
      this.storage?.setItem(APPEND_SEASON_KEY, v);
    } catch {
      // 🔴 書けなかった ── 次に書けるまで、読みは控え(書いた値)を返す(戻らない)
      this.saveFailed = true;
    }
  }
}

/** アプリ共有の 1 個。⚠ 読む側は必ずこれを引く(演出の描画器・設定画面の列・`演出を隠す` が同じ 1 つを読み書きする)。 */
export const appAppendSeason = new AppendSeasonStore();
