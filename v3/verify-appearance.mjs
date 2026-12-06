import assert from 'node:assert/strict';
import test from 'node:test';
import { planetAppearance, planetStyle } from './universe/planet-appearance.js';

test('v1 keeps existing family selection and pins appearance to project identity', () => {
  const first = planetAppearance('scale-01');
  assert.equal(first.key, '1:3:a4166f47');
  assert.equal(first.style, planetStyle('scale-01'));
  assert.deepEqual(planetAppearance('scale-01'), first);
  assert.deepEqual(planetAppearance('scale-01', first.style), first);
  const other = planetAppearance('scale-05');
  assert.equal(other.style, first.style);
  assert.notEqual(other.key, first.key);
  assert.notEqual(other.tilt, first.tilt);
  assert.notEqual(other.terrainScale, first.terrainScale);
  assert.notEqual(other.cloudThreshold, first.cloudThreshold);
});

test('20 project profiles vary within style and remain inside the render envelope', () => {
  const profiles = Array.from({ length: 20 }, (_, i) => planetAppearance(`scale-${String(i + 1).padStart(2, '0')}`));
  assert.equal(new Set(profiles.map(p => p.key)).size, 20);
  assert.equal(new Set(profiles.map(p => p.style)).size, 4);
  for (const profile of profiles) {
    assert.ok(profile.terrainScale >= 1.75 && profile.terrainScale <= 2.95);
    assert.ok(profile.atmosphereRadius >= .857 && profile.atmosphereRadius <= .885);
    assert.ok(profile.spin >= .065 && profile.spin <= .15);
    assert.ok(profile.style === 2 ? [2, 3].includes(profile.ringCount) : profile.ringCount === 0);
    assert.ok(profile.tint.every(value => value >= .83 && value <= 1.17));
  }
});
