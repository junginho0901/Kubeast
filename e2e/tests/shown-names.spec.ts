import { test, expect } from '@playwright/test'

import { namesHeld, namesOf, wordsIn } from './shown-names'

// What counts as a name of the data a screen showed, over texts made by hand. No browser, no cluster.

const CONSOLE = new Set(wordsIn('read-only open-source stand-in'))

test('names of pods, nodes and workloads are names; the console\'s own words and the cluster are not', () => {
  expect(namesOf('web-7d9f checkout-api.shop read-only kind-kubeast', 'kind-kubeast', CONSOLE)).toEqual(['web-7d9f', 'checkout-api.shop'])
})

test('times, decimals and addresses the console prints are not names', () => {
  expect(namesOf('Read at 2026-12-19 20:30:01 · 2026-12-19T11:30:01Z · 1234.5678 · 10.244.0.17 · node-old-1', 'self', CONSOLE)).toEqual(['node-old-1'])
})

test('the path of the read a reason names is not data, before or after', () => {
  expect(namesOf('[namespaces/shop-alpha/pods] e2e stand-in refused', 'self', CONSOLE)).toEqual([])
  expect(namesHeld(['shop-alpha'], 'Refresh failed at 2026-12-19: [namespaces/shop-alpha/pods] e2e stand-in says no')).toEqual([])
})

test('the path stays out of the names where the screen or a layer cut the reason', () => {
  expect(namesHeld(['shop-alpha'], 'Refresh failed: [namespaces/shop-alpha/pods] e2e st')).toEqual([])
  expect(namesHeld(['shop-alpha'], 'Refresh failed: [namespaces/shop-alpha/pods] e2e stand-in…')).toEqual([])
  expect(namesHeld(['shop-alpha'], 'Refresh failed: [namespaces/shop-alpha/pods]')).toEqual([])
})

test('a bracketed name of the data itself is a name, not the path of a read', () => {
  expect(namesOf('Owner [shop-alpha] checkout-api', 'self', CONSOLE)).toEqual(['shop-alpha', 'checkout-api'])
  expect(namesHeld(['shop-alpha'], '[shop-alpha] Running, 3 restarts')).toEqual(['shop-alpha'])
  expect(namesHeld(['shop-alpha'], '[shop-alpha] e2e standing order')).toEqual(['shop-alpha'])
})

test('a name left in a row or in a layer is held', () => {
  expect(namesHeld(['shop-alpha', 'node-old-1'], '{"items":["Node-Old-1 812m"]} [nodes/shop-alpha]')).toEqual(['node-old-1'])
})

test('a bracketed name at the end of a text is a name, and a cut reason inside JSON or a sentence is still a path', () => {
  expect(namesOf('Owner [shop-alpha]', 'self', CONSOLE)).toEqual(['shop-alpha'])
  expect(namesHeld(['shop-alpha'], 'Owner [shop-alpha]')).toEqual(['shop-alpha'])
  expect(namesHeld(['shop-alpha'], '{"reason":"Could not read: [namespaces/shop-alpha/pods] e2e st"}')).toEqual([])
  expect(namesHeld(['shop-alpha'], 'Could not read: [namespaces/shop-alpha/pods] e2e stand-in…, then')).toEqual([])
  expect(namesOf('[namespaces/shop-alpha/pods] e2e st"}', 'self', CONSOLE)).toEqual([])
})
