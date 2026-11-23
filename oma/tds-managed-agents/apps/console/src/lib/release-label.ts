const DEFAULT_RELEASE_LABEL = "beta 1.0";

export function formatOmaReleaseLabel(tag: string | undefined): string {
  if (!tag) return DEFAULT_RELEASE_LABEL;

  const beta = /^oma-beta-v\d+\.\d+\.\d+-beta\.(\d+)$/.exec(tag);
  if (beta) return `beta ${beta[1]}`;

  const ga = /^oma-ga-v(\d+\.\d+\.\d+)$/.exec(tag);
  if (ga) return `GA ${ga[1]}`;

  return DEFAULT_RELEASE_LABEL;
}
