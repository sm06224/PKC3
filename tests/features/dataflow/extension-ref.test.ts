/**
 * v4.2 PR-9 ⑥-1: 🔴 **`FROM weather.parquet` のように拡張子付きで書いた失敗に、外した名前で引く案内を添える**。
 * 直す前は「表が見つかりません」だけで、拡張子を外せば通ることが伝わらなかった。
 */
import { describe, expect, it } from 'vitest';
import {
  dataflowFailureText,
  extensionRefHint,
  extensionRefOf,
} from '../../../src/features/dataflow/eval-request';

const NAMES = { datasets: new Map([['weather', {}]]), views: new Map() } as unknown as Parameters<typeof dataflowFailureText>[1];

describe('拡張子付きの参照', () => {
  it('🔴 SQLite の `no such table: weather.parquet` は案内を添える(名前つき)', () => {
    const t = dataflowFailureText('Error: no such table: weather.parquet', NAMES);
    expect(t).toContain('「weather.parquet」が見つかりません');
    expect(t).toContain(extensionRefHint('weather'));
    expect(t).toContain('FROM weather)');
  });

  it('csv / json / 日本語の名前も拾う', () => {
    expect(extensionRefOf('no such table: 天気.csv')).toEqual({ base: '天気', written: '天気.csv' });
    expect(extensionRefOf('no such table: a.json')?.base).toBe('a');
    expect(extensionRefOf('Catalog Error: Table with name parquet does not exist!')).toEqual({ base: null, written: null });
    expect(
      extensionRefOf('Catalog Error: Catalog "weather" does not exist! ... Table with name parquet does not exist!')?.base,
    ).toBe('weather');
  });

  it('⚠ 対照: 拡張子の無い「表が無い」・関係ない失敗には添えない', () => {
    expect(extensionRefOf('no such table: weather')).toBeNull();
    expect(extensionRefOf('near "SELEC": syntax error')).toBeNull();
    expect(dataflowFailureText('no such table: 在庫', NAMES)).not.toContain('拡張子');
    // ⚠ 拡張子に似た語でも、失敗の文でなければ拾わない
    expect(extensionRefOf('weather.parquet')).toBeNull();
  });
});
