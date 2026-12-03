export const RESIDENTIAL_PROXY_HOST_SUFFIXES = [
  'hubcloud.',
  'hubcdn.',
  'hubdrive.',
  'gdflix.',
  'driveseed.',
  'driveleech.',
  'appdrive.',
  'dotflix.',
  'dtflix.',
] as const;

export type ResidentialProxyHostSuffix = (typeof RESIDENTIAL_PROXY_HOST_SUFFIXES)[number];
