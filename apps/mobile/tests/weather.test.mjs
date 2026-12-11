import assert from 'node:assert/strict';
import test from 'node:test';

import { parseOpenMeteo } from '../src/weather/parse.ts';

const documentedResponse = {
  latitude: 52.52,
  longitude: 13.419,
  generationtime_ms: 0.058,
  utc_offset_seconds: 0,
  timezone: 'GMT',
  timezone_abbreviation: 'GMT',
  elevation: 38,
  current_units: {
    time: 'iso8601',
    interval: 'seconds',
    temperature_2m: '°C',
    precipitation: 'mm',
    wind_speed_10m: 'km/h',
    weather_code: 'wmo code',
  },
  current: {
    time: '2022-07-01T12:00',
    interval: 900,
    temperature_2m: 21.3,
    precipitation: 0,
    wind_speed_10m: 11.9,
    weather_code: 3,
  },
};

test('parses the current block from a documented Open-Meteo response', () => {
  assert.deepEqual(parseOpenMeteo(documentedResponse), {
    temperature_c: 21.3,
    precipitation_mm: 0,
    wind_kmh: 11.9,
    weather_code: 3,
  });
});

test('missing current readings are rejected', () => {
  assert.equal(parseOpenMeteo({}), null);
  assert.equal(parseOpenMeteo({ current: null }), null);
  assert.equal(parseOpenMeteo({ current: [] }), null);
});

test('out-of-range readings are rejected', () => {
  const invalidReadings = [
    { temperature_2m: -90.1, precipitation: 0, wind_speed_10m: 0, weather_code: 0 },
    { temperature_2m: 70.1, precipitation: 0, wind_speed_10m: 0, weather_code: 0 },
    { temperature_2m: 0, precipitation: 1000.1, wind_speed_10m: 0, weather_code: 0 },
    { temperature_2m: 0, precipitation: 0, wind_speed_10m: 500.1, weather_code: 0 },
    { temperature_2m: 0, precipitation: 0, wind_speed_10m: 0, weather_code: 100 },
    { temperature_2m: 0, precipitation: 0, wind_speed_10m: 0, weather_code: 1.5 },
  ];
  for (const current of invalidReadings) {
    assert.equal(parseOpenMeteo({ current }), null);
  }
});

test('wrong reading types are rejected', () => {
  for (const key of [
    'temperature_2m',
    'precipitation',
    'wind_speed_10m',
    'weather_code',
  ]) {
    assert.equal(
      parseOpenMeteo({
        current: {
          ...documentedResponse.current,
          [key]: '3',
        },
      }),
      null,
    );
  }
});
