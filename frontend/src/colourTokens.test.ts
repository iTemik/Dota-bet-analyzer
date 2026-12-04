import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest blanks CSS imports, so read the files from disk. index.css is the one place that defines colour tokens.
const SRC = join(process.cwd(), 'src')

/** Reads every .css and .tsx file under src except tests and index.css, keyed by path relative to src. */
function readSources(): Record<string, string> {
    const files: Record<string, string> = {}
    for (const name of readdirSync(SRC, { recursive: true }) as string[]) {
        const path = name.split('\\').join('/')
        if (!/\.(css|tsx)$/.test(path) || path.endsWith('.test.tsx') || path === 'index.css') continue
        files[path] = readFileSync(join(SRC, name), 'utf8')
    }
    return files
}

const sources = readSources()

// Hex colours (#fff, #ffffff, #ffffff80) and rgb()/rgba()/hsl()/hsla() calls.
const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g

// CSS named colours (transparent and currentColor are allowed).
const NAMED_COLOURS = `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown
burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod
darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid
mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen
paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/)
const COLOUR_WORD = new RegExp(`(?<![\\w-])(?:${NAMED_COLOURS.join('|')})(?![\\w-])`, 'gi')
// CSS declaration "property: value"; only the value is checked, so white-space or --gold-bg never match.
const CSS_DECLARATION = /[\w-]+\s*:([^;{}]*)/g
// A quoted colour name in a component, e.g. style={{ color: 'white' }}.
const QUOTED_COLOUR = new RegExp(`['"\`](?:${NAMED_COLOURS.join('|')})['"\`]`, 'gi')

/** Blanks CSS comments, keeping line breaks so line numbers stay right. */
function stripCssComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
}

/** Lists the named colours used in one line: CSS declaration values, or quoted names in a component. */
function namedColours(path: string, line: string): string[] {
    if (!path.endsWith('.css')) return [...line.matchAll(QUOTED_COLOUR)].map((match) => match[0])
    return [...line.matchAll(CSS_DECLARATION)].flatMap((declaration) =>
        [...declaration[1].matchAll(COLOUR_WORD)].map((match) => match[0]),
    )
}

/** Lists "file:line: literal" for each colour literal or named colour in the given sources. */
function findColourLiterals(files: Record<string, string>): string[] {
    const found: string[] = []
    for (const [path, raw] of Object.entries(files)) {
        const text = path.endsWith('.css') ? stripCssComments(raw) : raw
        text.split('\n').forEach((line, index) => {
            const literals = [...line.matchAll(COLOUR_LITERAL)].map((match) => match[0])
            for (const literal of [...literals, ...namedColours(path, line)]) {
                found.push(`${path}:${index + 1}: ${literal}`)
            }
        })
    }
    return found
}

describe('colour tokens', () => {
    it('reads the stylesheets and components', () => {
        expect(Object.keys(sources)).toContain('App.css')
        expect(Object.keys(sources)).toContain('App.tsx')
        expect(Object.keys(sources)).toContain('components/TeamAutocomplete.css')
        expect(Object.keys(sources)).not.toContain('index.css')
    })

    it('finds hex and rgb/hsl literals', () => {
        expect(
            findColourLiterals({ 'a.css': '.x { color: #fff; }\n.y { background: rgba(0, 0, 0, 0.5); border: hsl(0 0% 0%); }' }),
        ).toEqual(['a.css:1: #fff', 'a.css:2: rgba(', 'a.css:2: hsl('])
        expect(findColourLiterals({ 'b.css': '.x { color: var(--accent); }' })).toEqual([])
    })

    it('finds named colours in CSS values and quoted in components', () => {
        expect(
            findColourLiterals({
                'a.css': '.x { color: white; }\n.y { border: 1px solid Black; background: var(--a) red; }',
                'b.tsx': "<span style={{ color: 'white' }} />",
            }),
        ).toEqual(['a.css:1: white', 'a.css:2: Black', 'a.css:2: red', "b.tsx:1: 'white'"])
    })

    it('skips look-alikes of named colours', () => {
        expect(
            findColourLiterals({
                'a.css':
                    '/* white buttons,\n red text */\n.white-btn:hover { white-space: nowrap; color: var(--gold-bg); border: 1px solid transparent; }',
                'b.tsx': '// Higher is green, lower is red\nconst hint = "Higher is green"',
            }),
        ).toEqual([])
    })

    it('uses no colour literals or named colours outside index.css (add a token there and use var(--token))', () => {
        expect(findColourLiterals(sources)).toEqual([])
    })
})
