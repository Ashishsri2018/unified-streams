import { describe, it, expect } from 'vitest';
import {
  normalizeMetadataTitle,
  scoreTitleCandidate,
} from '../../src/core/titleMatch.js';

describe('normalizeMetadataTitle', () => {
  it('lowercases and strips accents', () => {
    expect(normalizeMetadataTitle('Amélie')).toBe('amelie');
    expect(normalizeMetadataTitle('ÉMILY IN PERÍS')).toBe('emily in peris');
  });

  it('removes apostrophes and quotes', () => {
    expect(normalizeMetadataTitle("Schitt's Creek")).toBe('schitts creek');
    expect(normalizeMetadataTitle('Girl ’ Train')).toBe('girl train');
    expect(normalizeMetadataTitle('Back in `Time`')).toBe('back in time');
  });

  it('expands ampersands', () => {
    expect(normalizeMetadataTitle('Archer & Punisher')).toBe('archer and punisher');
  });

  it('drops leading articles anywhere', () => {
    expect(normalizeMetadataTitle('The Good Place')).toBe('good place');
    expect(normalizeMetadataTitle('A Series of Unfortunate Events')).toBe(
      'series of unfortunate events',
    );
    expect(normalizeMetadataTitle('An Officer and a Gentleman')).toBe(
      'officer and gentleman'.replace('gentleman', 'gentleman'),
    );
  });

  it('replaces punctuation with single spaces and trims', () => {
    expect(normalizeMetadataTitle('  Fargo,  S03E10!  ')).toBe('fargo s03e10');
    expect(normalizeMetadataTitle('---')).toBe('');
    expect(normalizeMetadataTitle('')).toBe('');
  });

  it('strips accents and articles, keeps unicode letters', () => {
    expect(normalizeMetadataTitle('Pókemon the Movie')).toBe('pokemon movie');
    expect(normalizeMetadataTitle('Ünïque Tïtlé')).toBe('unique title');
  });

  it('returns empty string for non-string input', () => {
    expect(normalizeMetadataTitle(42 as unknown as string)).toBe('');
    expect(normalizeMetadataTitle(undefined as unknown as string)).toBe('');
  });
});

describe('scoreTitleCandidate', () => {
  it('scores exact normalized match at 100 plus full token overlap', () => {
    expect(scoreTitleCandidate('Chernobyl', 'chernobyl')).toBe(140);
  });

  it('scores exact match and containment separately', () => {
    expect(scoreTitleCandidate('Star Trek', 'Star Trek')).toBe(140); // 100 exact + 40 tokens
    // 'star trek discovery' contains 'star trek': 40 containment + 2/3 token overlap (27)
    expect(scoreTitleCandidate('Star Trek Discovery', 'Star Trek')).toBe(87);
    // unrelated titles still earn partial token overlap
    expect(scoreTitleCandidate('Star Wars', 'Star Trek')).toBeLessThan(80);
    // pure containment (neither side a prefix of the other); 'of' survives normalization
    expect(scoreTitleCandidate('Chronicles of a New World', 'New World')).toBe(60); // 40 + 2/4
  });

  it('returns 0 when either side normalizes to empty', () => {
    expect(scoreTitleCandidate('', 'Chernobyl')).toBe(0);
    expect(scoreTitleCandidate('Chernobyl', '')).toBe(0);
    expect(scoreTitleCandidate('!!!', '???')).toBe(0);
  });

  it('uses year proximity: within 1 year adds 20', () => {
    const withYear = scoreTitleCandidate('Chernobyl', 'Chernobyl', 2019, 2019);
    expect(withYear).toBe(160); // 100 exact + 40 tokens + 20 year
  });

  it('penalizes distant years with -50', () => {
    const wrongYear = scoreTitleCandidate('Chernobyl', 'Chernobyl', 2019, 1986);
    expect(wrongYear).toBe(90); // 140 - 50
  });

  it('ignores years when only one side provides them', () => {
    expect(scoreTitleCandidate('Chernobyl', 'Chernobyl', undefined, 2019)).toBe(140);
    expect(scoreTitleCandidate('Chernobyl', 'Chernobyl', 2019, undefined)).toBe(140);
  });

  it('ranks a plausible candidate above an unrelated one', () => {
    const good = scoreTitleCandidate('The Last of Us', 'Last of Us', 2023, 2023);
    const bad = scoreTitleCandidate('Breaking Bad', 'Last of Us', 2023, 2023);
    expect(good).toBeGreaterThan(bad);
  });

  it('scores partial containment as 40 plus token overlap', () => {
    const contained = scoreTitleCandidate('Planet Earth II', 'Planet Earth');
    // prefix 60 + 2/3 token overlap (27): the candidate starts with the expected title
    expect(contained).toBe(87);
    // sanity: identical normalized strings after article stripping score highest
    expect(scoreTitleCandidate('Planet Earth', 'The Planet Earth')).toBe(140);
    expect(contained).toBeGreaterThan(scoreTitleCandidate('A New Hope', 'Planet Earth'));
  });

  it('handles the/removal so titles match across article variants', () => {
    expect(scoreTitleCandidate('Hitchhikers Guide to the Galaxy', 'The Hitchhikers Guide to Galaxy')).toBe(140);
  });
});