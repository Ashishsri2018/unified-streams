import { describe, it, expect } from 'vitest';
import {
  evaluateStreamFilter,
  filterStream,
  inferResolution,
  inferSizeBytes,
  inferSourceQualityTags,
  StreamFilterConfig,
  StremioStream,
} from '../../src/addon/filters.js';

describe('stream filters', () => {
  const baseConfig: StreamFilterConfig = {
    minRes: null,
    maxRes: null,
    includeUnknownRes: true,
    maxSizeGB: null,
    includeUnknownSize: true,
    subtitleMode: 'all',
    subtitleLangs: ['en'],
    includeUnknownSubtitleLang: true,
  };

  it('infers resolution correctly from stream properties', () => {
    expect(inferResolution({ quality: '1080p' })).toBe(1080);
    expect(inferResolution({ title: 'Movie 4K UHD Remux' })).toBe(2160);
    expect(inferResolution({ name: 'FastStream 720p HD' })).toBe(720);
    expect(inferResolution({ title: 'SD 480p' })).toBe(480);
    expect(inferResolution({ title: 'Unknown quality video' })).toBeNull();
  });

  it('infers size correctly from stream size or title text', () => {
    expect(inferSizeBytes({ size: 2147483648 })).toBe(2147483648);
    expect(inferSizeBytes({ title: 'Video 1080p - 2.5 GB' })).toBe(2.5 * 1024 * 1024 * 1024);
    expect(inferSizeBytes({ description: 'Size: 850 MB' })).toBe(850 * 1024 * 1024);
    expect(inferSizeBytes({ title: 'No size here' })).toBeNull();
  });

  it('filters by max resolution (e.g. 720p max excludes 1080p+)', () => {
    const config: StreamFilterConfig = { ...baseConfig, maxRes: 720, includeUnknownRes: false };

    const stream480: StremioStream = { quality: '480p', url: 'https://test/480.mp4' };
    const stream720: StremioStream = { quality: '720p', url: 'https://test/720.mp4' };
    const stream1080: StremioStream = { quality: '1080p', url: 'https://test/1080.mp4' };
    const stream4k: StremioStream = { quality: '2160p', url: 'https://test/4k.mp4' };
    const streamUnknown: StremioStream = { url: 'https://test/unknown.mp4' };

    expect(filterStream(stream480, config)).not.toBeNull();
    expect(filterStream(stream720, config)).not.toBeNull();
    expect(filterStream(stream1080, config)).toBeNull();
    expect(filterStream(stream4k, config)).toBeNull();
    expect(filterStream(streamUnknown, config)).toBeNull();
  });

  it('handles exact resolution when minRes === maxRes', () => {
    const config: StreamFilterConfig = { ...baseConfig, minRes: 1080, maxRes: 1080 };
    expect(filterStream({ quality: '1080p' }, config)).not.toBeNull();
    expect(filterStream({ quality: '720p' }, config)).toBeNull();
  });

  it('filters by file size in GB', () => {
    const config: StreamFilterConfig = { ...baseConfig, maxSizeGB: 2.0, includeUnknownSize: false };

    const small: StremioStream = { title: '1.2 GB', url: 'https://test/1.mp4' };
    const large: StremioStream = { title: '3.5 GB', url: 'https://test/2.mp4' };
    const unknown: StremioStream = { title: 'Movie', url: 'https://test/3.mp4' };

    expect(filterStream(small, config)).not.toBeNull();
    expect(filterStream(large, config)).toBeNull();
    expect(filterStream(unknown, config)).toBeNull();
  });

  it('detects source quality tags from stream text', () => {
    expect(inferSourceQualityTags({ title: 'Movie 2024 HDTC 1080p' })).toEqual(['hdtc']);
    expect(inferSourceQualityTags({ name: 'CAM 720p' })).toEqual(['cam']);
    expect(inferSourceQualityTags({ quality: 'HDCAM' })).toEqual(['cam', 'hdcam']);
    expect(inferSourceQualityTags({ title: 'Movie TS' })).toEqual(['ts']);
    expect(inferSourceQualityTags({ title: 'Movie 1080p BluRay' })).toEqual([]);
    expect(inferSourceQualityTags({ title: 'Camera-ready story 1080p' })).toEqual([]);
    expect(inferSourceQualityTags({ title: 'WP 2160p WEB-DL' })).toEqual(['wp']);
  });

  it('excludes streams by source quality tag when configured', () => {
    const config: StreamFilterConfig = { ...baseConfig, excludeQualities: ['cam', 'hdtc', 'ts'] };
    expect(filterStream({ title: 'Movie HDTC 1080p', url: 'https://test/1.mp4' }, config)).toBeNull();
    expect(filterStream({ title: 'Movie CAM 720p', url: 'https://test/2.mp4' }, config)).toBeNull();
    expect(filterStream({ title: 'Movie TS 720p', url: 'https://test/3.mp4' }, config)).toBeNull();
    expect(filterStream({ title: 'Movie 1080p WEB-DL', url: 'https://test/4.mp4' }, config)).not.toBeNull();
    // Default (unset): nothing filtered
    expect(filterStream({ title: 'Movie HDTC 1080p', url: 'https://test/5.mp4' }, baseConfig)).not.toBeNull();
    const evaluation = evaluateStreamFilter({ title: 'Movie HDTC', url: 'https://test/6.mp4' }, config);
    expect(evaluation.rejections[0]).toMatchObject({ code: 'quality-excluded', value: 'HDTC' });
  });

  it('filters subtitle tracks while never dropping the stream itself', () => {
    const subtitles = [
      { id: 'en', url: 'https://sub.test/en.vtt', lang: 'en' },
      { id: 'hi', url: 'https://sub.test/hi.vtt', lang: 'hi' },
      { id: 'und', url: 'https://sub.test/und.vtt', lang: 'und' },
    ];
    const stream: StremioStream = {
      title: '1080p',
      url: 'https://test/movie.mp4',
      subtitles,
    };

    // Mode: all preserves all subtitle tracks
    const allResult = filterStream(stream, { ...baseConfig, subtitleMode: 'all' });
    expect(allResult).not.toBeNull();
    expect(allResult?.subtitles).toEqual(subtitles);
    expect(allResult?.url).toBe('https://test/movie.mp4');

    // Mode: languages (en only, unknown included)
    const langResult = filterStream(stream, {
      ...baseConfig,
      subtitleMode: 'languages',
      subtitleLangs: ['en'],
      includeUnknownSubtitleLang: true,
    });
    expect(langResult).not.toBeNull();
    expect(langResult?.subtitles).toEqual([subtitles[0], subtitles[2]]);
    expect(langResult?.url).toBe('https://test/movie.mp4');

    // Mode: none strips subtitles but keeps stream intact
    const noneResult = filterStream(stream, { ...baseConfig, subtitleMode: 'none' });
    expect(noneResult).not.toBeNull();
    expect(noneResult?.subtitles).toBeUndefined();
    expect(noneResult?.url).toBe('https://test/movie.mp4');
  });

  it('reports why a stream is rejected', () => {
    const config: StreamFilterConfig = {
      ...baseConfig,
      minRes: 720,
      maxRes: 1080,
      includeUnknownRes: false,
      maxSizeGB: 2,
      includeUnknownSize: false,
    };

    expect(evaluateStreamFilter({ quality: '2160p', url: 'https://test/4k.mp4' }, config).rejection).toEqual({
      code: 'resolution-above-max',
      value: '4K',
    });
    expect(evaluateStreamFilter({ quality: '480p', url: 'https://test/480.mp4' }, config).rejection).toEqual({
      code: 'resolution-below-min',
      value: '480p',
    });
    expect(evaluateStreamFilter({ quality: '1080p', title: '8 GB', url: 'https://test/big.mp4' }, config).rejection).toEqual({
      code: 'size-above-max',
    });
    expect(evaluateStreamFilter({ quality: '1080p', url: 'https://test/nosize.mp4' }, config).rejection).toEqual({
      code: 'size-unknown',
    });
    expect(
      evaluateStreamFilter(
        { url: 'https://test/unknown.mp4' },
        { ...config, includeUnknownRes: false, maxSizeGB: null },
      ).rejection,
    ).toEqual({ code: 'resolution-unknown' });
  });
});
