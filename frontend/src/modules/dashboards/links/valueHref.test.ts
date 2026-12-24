import { describe, expect, it } from 'vitest'

import { valueHref, valueLinksOf, VALUE_MAX } from './valueHref'

const rule = { url: 'https://admin.example.com/orders/{{value}}' }
const frameHost = 'admin.example.com'

const made = (value: string, r = rule) => valueHref(r, value)

describe('the address a span value makes', () => {
  it('puts a plain value in the address, URI-encoded, and tells where it goes', () => {
    expect(made('ord-42')).toEqual({ href: 'https://admin.example.com/orders/ord-42', host: frameHost })
    expect(made('a b/c?d#e&f=g')?.href).toBe('https://admin.example.com/orders/a%20b%2Fc%3Fd%23e%26f%3Dg')
    expect(made('주문 1')?.href).toBe(`https://admin.example.com/orders/${encodeURIComponent('주문 1')}`)
    expect(valueHref({ url: 'http://x.example.com:8080/o?id={{value}}&v=1' }, 'a+b')?.href).toBe('http://x.example.com:8080/o?id=a%2Bb&v=1')
    expect(valueHref({ url: 'https://x.example.com/#/orders/{{value}}' }, '9')?.href).toBe('https://x.example.com/#/orders/9')
  })

  it('stays on the template host and scheme whatever the value holds', () => {
    // a value that is another scheme, another host, a protocol-relative address, user information or a backslash path is text
    for (const v of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>', 'https://evil.example.org/x', '//evil.example.org', '/\\evil.example.org', 'evil.example.org@x', 'user:pw@evil.example.org', '@evil.example.org', 'admin.example.com.evil.org', '\\\\evil.example.org', '%2F%2Fevil.example.org']) {
      const h = made(v)
      expect(h, v).not.toBeNull()
      const url = new URL((h as { href: string }).href)
      expect(url.protocol, v).toBe('https:')
      expect(url.host, v).toBe(frameHost)
      expect(url.username + url.password, v).toBe('')
      expect(url.pathname.startsWith('/orders/'), v).toBe(true)
    }
    // the same where the value stands in the query or the fragment
    for (const r of [{ url: 'https://admin.example.com/find?order={{value}}' }, { url: 'https://admin.example.com/#/orders/{{value}}' }]) {
      for (const v of ['//evil.example.org', 'https://evil.example.org', 'a@b', '..%2F..%2Fx']) {
        const url = new URL(valueHref(r, v)?.href as string)
        expect(url.host).toBe(frameHost)
      }
    }
  })

  it('makes no link for a value that climbs a path, breaks a line, is empty, too long, cut, or not a value', () => {
    for (const v of ['', '.', '..', 'a\nb', 'a\rb', '\n', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'order…', 'x'.repeat(VALUE_MAX + 1)]) expect(made(v), JSON.stringify(v)).toBeNull()
    expect(made('x'.repeat(VALUE_MAX))).not.toBeNull()
    expect(valueHref(rule, undefined)).toBeNull()
    expect(valueHref(rule, null)).toBeNull()
    expect(valueHref(rule, 5 as unknown as string)).toBeNull()
  })

  it('does not turn an encoded dot or slash into a climb: the percent sign is text too', () => {
    for (const v of ['%2e%2e', '%2E%2E', '..%2F', '%2e%2e%2f%2e%2e', '../..', '..\\..', 'a/../b']) {
      const h = made(v)
      expect(h, v).not.toBeNull()
      // the made address holds no raw dot segment and no raw slash of the value, and every percent of the value is itself encoded
      const path = new URL((h as { href: string }).href).pathname
      expect(path.split('/').slice(2).filter((seg) => seg === '.' || seg === '..' || seg.toLowerCase() === '%2e%2e' || seg.toLowerCase() === '%2e'), v).toEqual([])
      expect(path.split('/').length, v).toBe(3)
    }
    expect(made('..%2F')?.href).toBe('https://admin.example.com/orders/..%252F')
  })

  it('refuses a template that is no http(s) address with {{value}} once after its host and no user information', () => {
    for (const url of [
      'javascript:alert({{value}})', 'ftp://a.example.com/{{value}}', '//a.example.com/{{value}}', 'https://a.example.com/orders', 'https://a.example.com/{{value}}/{{value}}',
      'https://{{value}}.example.com/x', 'https://a.example.com{{value}}', 'https://user:pw@a.example.com/{{value}}', 'https://user@a.example.com/{{value}}', 'https://a.example.com@evil.example.org/{{value}}',
      '{{value}}https://a.example.com/', 'https:///{{value}}', 'not an address {{value}}',
    ]) {
      expect(valueHref({ url }, 'ok'), url).toBeNull()
    }
  })

  it('draws a link for each rule whose attribute the span has, in the rules order', () => {
    const rules = [
      { attribute: 'order.id', title: 'Order', url: 'https://admin.example.com/orders/{{value}}' },
      { attribute: 'user.id', title: 'User', url: 'https://admin.example.com/users/{{value}}' },
      { attribute: 'order.id', title: 'Order (audit)', url: 'https://audit.example.com/?o={{value}}' },
    ]
    expect(valueLinksOf(rules, { 'order.id': '7', 'http.route': '/x' }).map((l) => [l.title, l.href, l.host])).toEqual([
      ['Order', 'https://admin.example.com/orders/7', 'admin.example.com'],
      ['Order (audit)', 'https://audit.example.com/?o=7', 'audit.example.com'],
    ])
    expect(valueLinksOf(rules, { 'order.id': '..' })).toEqual([])
    expect(valueLinksOf(rules, undefined)).toEqual([])
    expect(valueLinksOf(undefined, { 'order.id': '7' })).toEqual([])
  })
})

describe('a value that cannot be written as an address', () => {
  it('makes no link for a lone surrogate, and does not throw', () => {
    expect(() => made('a\ud800b')).not.toThrow()
    expect(made('a\ud800b')).toBeNull()
    expect(made('😀')?.href).toBe(`https://admin.example.com/orders/${encodeURIComponent('😀')}`)
  })
})
