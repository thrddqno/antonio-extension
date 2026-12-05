import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, fontFamily, limitCustomFontInput, normalizeCustomFont, normalizeTheme } from './theme';

describe('theme normalization', () => {
  it('accepts a complete valid theme and rejects partial themes', () => {
    expect(normalizeTheme(DEFAULT_THEME)).toEqual(DEFAULT_THEME);
    expect(normalizeTheme({ accent: '#ffffff' })).toBeNull();
  });

  it('sanitizes custom font-family values and retains a monospace fallback', () => {
    expect(normalizeCustomFont('  Iosevka  ')).toBe('Iosevka');
    expect(normalizeCustomFont('bad; color: red')).toBe('');
    expect(limitCustomFontInput('iA Writer ')).toBe('iA Writer ');
    expect(fontFamily('custom', 'Iosevka')).toBe('Iosevka, ui-monospace, monospace');
    expect(fontFamily('custom', '')).toContain('ui-monospace');
  });

  it('supports the font family aliases commonly installed by Omarchy', () => {
    expect(fontFamily('jetbrains', '')).toContain('"JetBrainsMono Nerd Font"');
    expect(fontFamily('cascadia', '')).toContain('"CaskaydiaMono Nerd Font"');
    expect(fontFamily('ibm-plex', '')).toContain('"BlexMono Nerd Font"');
  });
});
