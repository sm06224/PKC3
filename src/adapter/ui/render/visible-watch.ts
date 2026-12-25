/**
 * 🔴 **「見えたとき」を 1 つの口で受ける**(#1223 で `mermaid-hydrate.ts` から取り出した)。
 *
 * 図(mermaid / chart)の「**描くのは見えたとき**」(user 指示 2026-08-03)と、本文に埋め込んだ
 * SQL の答え(` ```sql embed `)の「見えたときに引く」は**同じ作法**である。
 * ⚠ 後者のために別の `IntersectionObserver` の組み方を書くと、「見えたかの判定」が 2 か所に
 *   なる(CLAUDE.md §7)── 段⑪ で観測器が 121 個できたのと同じ失敗の入口でもある。
 * 🔑 だから**ここへ 1 本**に寄せ、呼ぶ側は「見えた要素を 1 度だけ受け取る」だけを知る。
 *   観測器は**呼ぶ側が 1 つ**持つ(`watchVisible` を要素ごとに呼ばない)。
 */
export interface VisibleWatch {
  observe(host: Element): void;
  unobserve(host: Element): void;
  disconnect(): void;
}

/**
 * @param seen 見えた要素ごとに**1 度だけ**呼ぶ(呼ぶ前に観測を外す)。
 *   ⚠ 見えなくなっても呼ばない(`isIntersecting` のときだけ)。同じ要素の便りがまとめて届いたら、いちばん新しい 1 通で決める。
 */
export function watchVisible(
  seen: (host: HTMLElement) => void,
  /**
   * 「見えた」の基準。🔴 既定は画面そのもの。**スクロールする器の中の要素を、画面の外の手前から
   * 描き始めたい**ときは、`root`(その器)と `rootMargin`(手前の余白)を渡す ── 板の枠(#529 W3-③)。
   * ⚠ 余白は `root` が決まって初めて効く(器の外へ伸びる余白は、器が切るので「見えない」ままになる)。
   */
  options?: IntersectionObserverInit,
): VisibleWatch {
  const io = new IntersectionObserver((entries) => {
    /**
     * 🔴 **同じ要素の便りは、いちばん新しい 1 通で決める**(#2315)。
     * ⚠ 手が塞がっている(打ち始めにプレビューを作り直した直後など)と、ブラウザは 2 回分の判定をまとめて 1 度に届ける
     *   ── 「見えた(作り直した直後、まだ末尾にいた)」と「見えない(カーソルの位置へ動いた後)」が同じ束に並ぶ。
     *   直す前は束を頭から読み、古い「見えた」で、もう画面から約 2 万 px 下にある図を打ち始めの 26 ミリ秒後に焼き始めた
     *   (画面の自動テストが重い回だけ落ちて分かった)。束は時刻順なので、後ろの 1 通が今の状態。
     */
    const latest = new Map<Element, IntersectionObserverEntry>();
    for (const e of entries) latest.set(e.target, e);
    for (const e of latest.values()) {
      if (!e.isIntersecting) continue;
      const host = e.target as HTMLElement;
      io.unobserve(host);
      seen(host);
    }
  }, options);
  return {
    observe: (host) => io.observe(host),
    unobserve: (host) => io.unobserve(host),
    disconnect: () => io.disconnect(),
  };
}
