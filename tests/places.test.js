import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCoords, photonUrl, placeFromPhoton, dedupePlaces, nominatimUrl, placeFromNominatim } from '../src/places.js';

test('coordinates typed or pasted', () => {
  assert.deepEqual(parseCoords('4.6946, -74.0306'), { lat: 4.6946, lng: -74.0306 });
  assert.deepEqual(parseCoords('4.6946 -74.0306'), { lat: 4.6946, lng: -74.0306 });
  assert.deepEqual(parseCoords('https://www.google.com/maps/@4.6870,-74.0452,15z'), { lat: 4.687, lng: -74.0452 });
  assert.equal(parseCoords('Parque 93'), null);
  assert.equal(parseCoords('95.1, 10.2'), null); // not a latitude
});

test('Google Maps place link: the pin wins over the view centre', () => {
  const link = 'https://www.google.com/maps/place/Parque+93/@4.6770,-74.0500,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d4.6767!4d-74.0482';
  assert.deepEqual(parseCoords(link), { lat: 4.6767, lng: -74.0482 });
});

test('search URL rounds the bias point to ~1 km', () => {
  const u = new URL(photonUrl('parque 93', [4.687034, -74.045219], { zoom: 17 }));
  assert.equal(u.hostname, 'photon.komoot.io');
  assert.equal(u.searchParams.get('q'), 'parque 93');
  assert.equal(u.searchParams.get('lat'), '4.69');
  assert.equal(u.searchParams.get('lon'), '-74.05');
  assert.equal(u.searchParams.get('zoom'), '14');
  assert.equal(new URL(photonUrl('x')).searchParams.get('lat'), null);
});

test('Photon feature to a suggestion', () => {
  const f = { geometry: { coordinates: [-74.0482, 4.6767] }, properties: { name: 'Parque de la 93', street: 'Calle 93A', district: 'Chicó', city: 'Bogotá', state: 'Bogotá', country: 'Colombia', osm_value: 'park' } };
  assert.deepEqual(placeFromPhoton(f), { lat: 4.6767, lng: -74.0482, title: 'Parque de la 93', sub: 'Calle 93A, Chicó, Bogotá, Colombia', type: 'park' });
  const addr = placeFromPhoton({ geometry: { coordinates: [-74, 4.6] }, properties: { street: 'Carrera 7', housenumber: '116-50', city: 'Bogotá' } });
  assert.equal(addr.title, 'Carrera 7 116-50');
  assert.equal(addr.sub, 'Bogotá');
});

test('Nominatim fallback URL: rounded bias box, not bounded', () => {
  const u = new URL(nominatimUrl('usaquen', [4.694612, -74.030611]));
  assert.equal(u.hostname, 'nominatim.openstreetmap.org');
  assert.equal(u.searchParams.get('format'), 'jsonv2');
  assert.equal(u.searchParams.get('viewbox'), '-74.53,5.19,-73.53,4.19');
  assert.equal(u.searchParams.get('bounded'), null);
});

test('Nominatim result to a suggestion', () => {
  const r = { lat: '4.6946', lon: '-74.0306', name: 'Usaquén', type: 'suburb', display_name: 'Usaquén, Bogotá, Bogotá, Distrito Capital, Colombia', address: { suburb: 'Usaquén', city: 'Bogotá', state: 'Bogotá, Distrito Capital', country: 'Colombia' } };
  assert.deepEqual(placeFromNominatim(r), { lat: 4.6946, lng: -74.0306, title: 'Usaquén', sub: 'Bogotá, Bogotá, Distrito Capital, Colombia', type: 'suburb' });
  const addr = placeFromNominatim({ lat: '4.7', lon: '-74', name: '', display_name: 'Carrera 7 116, Bogotá, Colombia', address: { road: 'Carrera 7', house_number: '116', city: 'Bogotá', country: 'Colombia' } });
  assert.equal(addr.title, 'Carrera 7 116');
  assert.equal(addr.sub, 'Bogotá, Colombia');
});

test('repeats are dropped', () => {
  const a = { lat: 1, lng: 2, title: 'Calle 100', sub: 'Bogotá' };
  assert.equal(dedupePlaces([a, { ...a, lat: 1.001 }, { ...a, sub: 'Cali' }, { title: 'bad', sub: '', lat: NaN, lng: 1 }]).length, 2);
});
