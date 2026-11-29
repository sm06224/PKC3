/**
 * 🔴 **IndexedDB の接続を握り続けるストアの共通の器**(v4.2 PR-9 ①)。
 *
 * ## 直す前の壊れ方
 *
 * 各ストアは `this.db` に `IDBDatabase` を 1 度開いて握り続けていた。ブラウザは
 * 次のときに**こちらへ断らずに**接続を閉じる:
 * - ストレージの圧迫・ユーザーによる閲覧データの削除(`close` イベント)
 * - 別のタブが新しい版で同じ DB を開こうとした(`versionchange` イベント)
 *
 * 閉じた接続で `db.transaction()` を呼ぶと `InvalidStateError: The database
 * connection is closing.` が**同期で**投げられる。`this.db` は閉じた物を指したままなので、
 * **ページを読み込み直すまで永遠に**「添付を読み込めません」が出続けた。
 *
 * ## 直し方(3 つを揃える)
 *
 * 1. `onclose` で握っている物を手放す(次の呼び出しで開き直す)
 * 2. `onversionchange` で自分から閉じて手放す(他タブの版上げを塞がない)
 * 3. それでも閉じた物を掴んだ回(イベントより先に呼ばれた等)は、
 *    `InvalidStateError` / 文言に `closing` `closed` を含むエラーを見て
 *    **1 回だけ**開き直して同じ処理をやり直す。⚠ 2 回目の失敗はそのまま返す(無限に回さない)
 *
 * ⚠ やり直す処理は**最初から丸ごと**やり直される ── 渡す処理は冪等(put / delete /
 *   読むだけ)であること。閉じた接続での失敗は `db.transaction()` の時点で起きるので、
 *   通常は 1 バイトも書かれる前に落ちている。
 */

/** 接続が閉じた(閉じかけている)ことによる失敗か。⚠ 判定はここ 1 か所。 */
export function isConnectionClosingError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const name = (e as { name?: unknown }).name;
  if (name === 'InvalidStateError') return true;
  const message = (e as { message?: unknown }).message;
  return typeof message === 'string' && /\bclos(?:ing|ed)\b/i.test(message);
}

export class IdbConnection {
  private db: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;

  constructor(private readonly open: () => Promise<IDBDatabase>) {}

  /** いま使える接続(無ければ開く)。⚠ 同時に呼ばれても開くのは 1 回。 */
  get(): Promise<IDBDatabase> {
    if (this.db !== null) return Promise.resolve(this.db);
    this.opening ??= this.open()
      .then((db) => {
        this.adopt(db);
        return db;
      })
      .finally(() => {
        this.opening = null; // ⚠ 失敗を覚えない(次に呼ばれたらまた開く)
      });
    return this.opening;
  }

  private adopt(db: IDBDatabase): void {
    this.db = db;
    db.onclose = () => {
      if (this.db === db) this.db = null;
    };
    db.onversionchange = () => {
      db.close();
      if (this.db === db) this.db = null;
    };
  }

  private drop(db: IDBDatabase): void {
    if (this.db === db) this.db = null;
    try {
      db.close();
    } catch {
      // ⚠ 既に閉じている物を閉じ直せなくても構わない
    }
  }

  /** 接続を渡して `run` を回す。接続切れなら 1 回だけ開き直してやり直す。 */
  async run<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await this.get();
    try {
      return await run(db);
    } catch (e) {
      if (!isConnectionClosingError(e)) throw e;
      this.drop(db);
      return run(await this.get());
    }
  }

  close(): void {
    const db = this.db;
    this.db = null;
    db?.close();
  }
}
