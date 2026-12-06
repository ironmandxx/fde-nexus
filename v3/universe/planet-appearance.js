export const planetStyles = ['岩质山脊', '海盆大陆', '环带气态', '极地裂冰'];
export const planetStyle = id => hash(id) % planetStyles.length;
export const appearanceVersion = 1;

export function hash(text) {
  return [...text].reduce((value, char) => Math.imul(value ^ char.codePointAt(0), 16777619), 2166136261) >>> 0;
}

export function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function planetAppearance(id, style = planetStyle(id)) {
  const seed = hash('nexus-planet-v' + appearanceVersion + ':' + id);
  const sample = random(seed);
  const range = (low, high) => low + (high - low) * sample();
  const tint = range(-.17, .17);
  return {
    key: `${appearanceVersion}:${style}:${seed.toString(16)}`,
    style,
    geology: [range(0, 2), range(0, 2), range(0, 2)],
    terrainScale: range(1.75, 2.95),
    coastShift: range(-.085, .065),
    bands: range(16, 31),
    tint: [1 + tint, 1 + tint * .27, 1 - tint],
    atmosphereRadius: range(.857, .885),
    cloudScale: range(1.85, 3.4),
    cloudThreshold: range(.43, .57),
    tilt: range(-.42, .33),
    spin: range(.065, .15),
    ringSpread: range(.85, 1.18),
    ringDepth: range(.24, .44),
    ringCount: style === 2 ? Math.floor(range(2, 4)) : 0,
  };
}
