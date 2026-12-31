import { describe, expect, it } from 'vitest';
import {
  compositeOver,
  contrastRatio,
  isLargeText,
  parseCssColor,
} from './colorMath';

describe('WCAG color math', () => {
  it('parses hex, rgb, rgba, and named CSS colors', () => {
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('#0f172a')).toEqual({ r: 15, g: 23, b: 42, a: 1 });
    expect(parseCssColor('rgb(154, 164, 178)')).toEqual({ r: 154, g: 164, b: 178, a: 1 });
    expect(parseCssColor('rgba(0, 0, 0, 0.5)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseCssColor('rgb(255 0 128 / 50%)')).toEqual({ r: 255, g: 0, b: 128, a: 0.5 });
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('computes accurate WCAG 2.1 contrast ratios', () => {
    const black = parseCssColor('#000000')!;
    const white = parseCssColor('#ffffff')!;
    expect(contrastRatio(black, white)).toBe(21);

    const mutedText = parseCssColor('#9aa4b2')!;
    const lightBg = parseCssColor('#f1f5f9')!;
    const lowRatio = contrastRatio(mutedText, lightBg);
    expect(lowRatio).toBeGreaterThan(2.0);
    expect(lowRatio).toBeLessThan(2.6);

    const darkGreen = parseCssColor('#14532d')!;
    const softGreen = parseCssColor('#dcfce7')!;
    expect(contrastRatio(darkGreen, softGreen)).toBeGreaterThan(7.0);
  });

  it('composites translucent colors over opaque backgrounds', () => {
    const halfBlack = { r: 0, g: 0, b: 0, a: 0.5 };
    const white = { r: 255, g: 255, b: 255, a: 1 };
    expect(compositeOver(halfBlack, white)).toEqual({ r: 128, g: 128, b: 128, a: 1 });
  });

  it('classifies WCAG large text accurately', () => {
    expect(isLargeText(24, 400)).toBe(true);
    expect(isLargeText(19, 700)).toBe(true);
    expect(isLargeText(16, 400)).toBe(false);
    expect(isLargeText(18, 700)).toBe(false);
  });
});
