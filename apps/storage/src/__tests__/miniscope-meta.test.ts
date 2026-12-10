import { describe, expect, it } from 'vitest';
import { fpsFromMiniscopeMeta, isMiniscopeMeta, parseFps } from '../lib/miniscope-meta.ts';

describe('parseFps', () => {
  it('reads numbers and DAQ text', () => {
    expect(parseFps(30)).toBe(30);
    expect(parseFps(19.98)).toBe(19.98);
    expect(parseFps('30FPS')).toBe(30);
    expect(parseFps('20 fps')).toBe(20);
    expect(parseFps(' 15 Hz ')).toBe(15);
    expect(parseFps('60')).toBe(60);
  });

  it('refuses anything else', () => {
    for (const v of [0, -5, 5000, Number.NaN, '', 'fast', '30 FPS please', null, true, [30], {}]) {
      expect(parseFps(v)).toBeNull();
    }
  });
});

describe('fpsFromMiniscopeMeta', () => {
  it('reads a V4 device metaData.json ("frameRate": "30FPS")', () => {
    const text = JSON.stringify({
      deviceName: 'Miniscope',
      deviceType: 'Miniscope_V4_BNO',
      frameRate: '30FPS',
      framesPerFile: 1000,
      gain: 'High',
      led0: 12,
    });
    expect(fpsFromMiniscopeMeta(text)).toBe(30);
  });

  it('matches keys in any case and spelling', () => {
    expect(fpsFromMiniscopeMeta('{"FPS": 20}')).toBe(20);
    expect(fpsFromMiniscopeMeta('{"frame_rate": "15"}')).toBe(15);
    expect(fpsFromMiniscopeMeta('{"FramesPerSecond": 22.5}')).toBe(22.5);
  });

  it('finds the rate nested under a device, the top level first', () => {
    const nested = {
      researcher: 'x',
      miniscopes: { 'My V4 Miniscope': { deviceType: 'Miniscope_V4_BNO', frameRate: '20FPS' } },
      cameras: [{ deviceName: 'BehavCam', frameRate: '60FPS' }],
    };
    expect(fpsFromMiniscopeMeta(JSON.stringify(nested))).toBe(20);
    expect(fpsFromMiniscopeMeta(JSON.stringify({ ...nested, fps: 25 }))).toBe(25);
  });

  it('skips unusable values and keeps looking', () => {
    expect(fpsFromMiniscopeMeta('{"frameRate": "unknown", "device": {"fps": 30}}')).toBe(30);
  });

  it('gives null for bad JSON, no rate, or a non-object', () => {
    expect(fpsFromMiniscopeMeta('{not json')).toBeNull();
    expect(fpsFromMiniscopeMeta('')).toBeNull();
    expect(fpsFromMiniscopeMeta('{"framesPerFile": 1000, "gain": "High"}')).toBeNull();
    expect(fpsFromMiniscopeMeta('30')).toBeNull();
    expect(fpsFromMiniscopeMeta('null')).toBeNull();
  });

  it('knows the DAQ file name in any case', () => {
    expect(isMiniscopeMeta('metaData.json')).toBe(true);
    expect(isMiniscopeMeta('METADATA.JSON')).toBe(true);
    expect(isMiniscopeMeta('meta.json')).toBe(false);
  });
});
