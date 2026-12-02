import { describe, it, expect } from 'vitest';
import { buildFilteredOutStreams } from '../../src/addon/filterNotice.js';
import type { StreamFilterConfig } from '../../src/addon/filters.js';

describe('filtered-out notices', () => {
  const config: StreamFilterConfig = {
    minRes: null,
    maxRes: 720,
    includeUnknownRes: false,
    maxSizeGB: 2,
    includeUnknownSize: false,
    subtitleMode: 'all',
    subtitleLangs: [],
    includeUnknownSubtitleLang: true,
  };

  it('builds one informational stream per fleet with reasons and a filter link', () => {
    const notices = buildFilteredOutStreams(
      [
        {
          fleet: 'nuvio',
          count: 2,
          reasons: [
            { code: 'size-unknown', count: 1, values: [] },
            { code: 'resolution-above-max', count: 1, values: ['1080p', '4K'] },
          ],
        },
        {
          fleet: 'vega',
          count: 1,
          reasons: [{ code: 'size-above-max', count: 1, values: [] }],
        },
      ],
      config,
      'https://streams.example.com/#filters',
    );

    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatchObject({
      name: 'Streams Filtered Out',
      title:
        '2 stream(s) found on Nuvio, but hidden by your active filters: unknown file size excluded; resolution above 720p (1080p, 4K).',
      externalUrl: 'https://streams.example.com/#filters',
    });
    expect(notices[1].title).toBe(
      '1 stream(s) found on Vega, but hidden by your active filters: max size 2 GB.',
    );
  });

  it('returns no notice for an empty report', () => {
    expect(buildFilteredOutStreams([], config, 'https://streams.example.com/#filters')).toEqual([]);
  });
});
