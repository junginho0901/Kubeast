import postcss from 'postcss'
import { describe, expect, it } from 'vitest'

// @ts-expect-error the calculator is a plain script with no types
import { matches, nodes, parseHtml, parseSelector, px, resolve, styleOf, stylesheet } from '../../scripts/css-values.mjs'

// seed-values.mjs holds the console's parts to SEED's values with no browser, so what it reads of a stylesheet is what
// this calculator says of it: the cascade, the selectors and the lengths a browser would give.

type Styled = { all: Map<string, string>; own: Map<string, string> }
const styled = (css: string, html: string, tag = 'button'): Styled => {
  const top = parseHtml(html)
  return styleOf([...nodes(top)].find((n: { tag: string }) => n.tag === tag), stylesheet(postcss, css))
}
const own = (css: string, html: string, prop: string) => styled(css, html).own.get(prop)

describe('the values a stylesheet gives an element', () => {
  it('a later layer wins over an earlier one, a rule outside layers over both, important the other way round', () => {
    const layers = '@layer base, components, utilities;'
    expect(own(`${layers} @layer utilities { .h { height: 1px } } @layer components { button.a.b { height: 2px } }`, '<button class="a b h"></button>', 'height')).toBe('1px')
    expect(own(`${layers} .a { height: 3px } @layer utilities { .b { height: 1px } }`, '<button class="a b"></button>', 'height')).toBe('3px')
    expect(own(`${layers} @layer base { .a { height: 4px !important } } @layer utilities { .a { height: 1px !important } }`, '<button class="a"></button>', 'height')).toBe('4px')
  })

  it('specificity comes before order, and :where adds none', () => {
    expect(own('.a.b { height: 1px } .a { height: 2px }', '<button class="a b"></button>', 'height')).toBe('1px')
    expect(own(':where(.a.b) { height: 1px } button { height: 2px }', '<button class="a b"></button>', 'height')).toBe('2px')
    expect(own('.a { height: 1px } .b { height: 2px }', '<button class="a b"></button>', 'height')).toBe('2px')
    expect(own('.a { height: 1px }', '<button class="a" style="height:9px"></button>', 'height')).toBe('9px')
  })

  it('reads the element at rest on a wide screen: no hover, no narrow rule, an attribute as written', () => {
    expect(own('.a { height: 1px } .a:hover { height: 2px } @media (width < 640px) { .a { height: 3px } }', '<button class="a"></button>', 'height')).toBe('1px')
    expect(own('.a { height: 1px } @media (min-width: 1024px) { .a { height: 3px } }', '<button class="a"></button>', 'height')).toBe('3px')
    expect(own('.a[aria-busy="true"] { height: 2px }', '<button class="a" aria-busy="true"></button>', 'height')).toBe('2px')
    const [el] = nodes(parseHtml('<button class="text-[14px]"></button>'))
    expect(matches(el, parseSelector('[class*="text-["]'))).toBe(true)
    expect(matches(el, parseSelector('.text-\\[14px\\]'))).toBe(true)
  })

  it('type and variables come from the parent, a box does not', () => {
    const { all } = styled(':root { --s: 4px } .p { font-size: 14px; --s: 6px; height: 40px }', '<div class="p"><button></button></div>')
    expect([all.get('font-size'), all.get('--s'), all.get('height')]).toEqual(['14px', '6px', undefined])
  })

  it('works a length out in px, and says null for what is not one', () => {
    const vars = new Map([['--spacing', '0.225rem'], ['--a', 'var(--b)'], ['--b', 'initial']])
    expect(px(resolve('calc(var(--spacing) * 10)', vars))).toBeCloseTo(36)
    expect(px(resolve('var(--a, 5px)', vars))).toBe(5)
    expect(resolve('var(--none)', vars)).toBeNull()
    expect(px('max(24px, 1.5rem - 2px)')).toBe(24)
    expect(px('calc(infinity * 1px)')).toBe(Infinity)
    expect([px('auto'), px('50%'), px('none')]).toEqual([null, null, null])
  })
})
