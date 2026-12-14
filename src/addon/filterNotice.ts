import type { StremioStream, StreamFilterConfig } from './filters.js';
import { SOURCE_QUALITY_LABELS } from './filters.js';
import type { FilteredFleetSummary, FilteredReasonSummary } from './merge.js';

const FLEET_LABELS: Record<string, string> = {
  sa7: 'SA7',
  nuvio: 'Nuvio',
  vega: 'Vega',
};

function fleetLabel(fleet: string): string {
  return FLEET_LABELS[fleet] ?? fleet.charAt(0).toUpperCase() + fleet.slice(1);
}

function formatResolution(value: number | null): string {
  if (value === null) return 'unknown';
  if (value >= 4320) return '8K';
  if (value === 2160) return '4K';
  return `${value}p`;
}

function formatValues(values: string[]): string {
  if (values.length === 0) return '';
  const shown = values.slice(0, 4);
  const suffix = values.length > shown.length ? ', ...' : '';
  return ` (${shown.join(', ')}${suffix})`;
}

function reasonLabel(reason: FilteredReasonSummary, config: StreamFilterConfig): string {
  switch (reason.code) {
    case 'resolution-above-max':
      return `resolution above ${formatResolution(config.maxRes)}${formatValues(reason.values)}`;
    case 'resolution-below-min':
      return `resolution below ${formatResolution(config.minRes)}${formatValues(reason.values)}`;
    case 'resolution-unknown':
      return 'unknown resolution excluded';
    case 'size-above-max':
      return config.maxSizeGB === null ? 'file size limit' : `max size ${config.maxSizeGB} GB`;
    case 'size-unknown':
      return 'unknown file size excluded';
    case 'quality-excluded': {
      // `value` carries the matched labels for this fleet; fall back to the
      // configured tags when a legacy summary has no values.
      const labels = reason.values.length > 0
        ? reason.values
        : (config.excludeQualities ?? []).map((tag) => SOURCE_QUALITY_LABELS[tag]);
      return `source quality excluded${formatValues(labels)}`;
    }
  }
}

export function buildFilteredOutStreams(
  filteredByFleet: FilteredFleetSummary[],
  config: StreamFilterConfig,
  filterSettingsUrl: string,
): StremioStream[] {
  return filteredByFleet.map((fleet) => {
    const reasons = fleet.reasons.map((reason) => reasonLabel(reason, config)).join('; ');
    return {
      name: 'Streams Filtered Out',
      title: `${fleet.count} stream(s) found on ${fleetLabel(fleet.fleet)}, but hidden by your active filters: ${reasons}.`,
      externalUrl: filterSettingsUrl,
    };
  });
}
