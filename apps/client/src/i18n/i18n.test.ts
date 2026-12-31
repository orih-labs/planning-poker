import i18n from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { INLINE_DICTIONARIES, LOCALE_LOADERS, en } from './dictionary';
import { normalizeLanguage, readInitialLanguage } from './i18n-provider';
import { LANGUAGE_STORAGE_KEY, LANGUAGES } from './languages';

describe('language selection', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    });

    it('accepts a full tag, a bare language and a regional variant', () => {
        expect(normalizeLanguage('pt-BR')).toBe('pt-BR');
        expect(normalizeLanguage('pt')).toBe('pt-BR');
        expect(normalizeLanguage('pt-PT')).toBe('pt-BR');
        expect(normalizeLanguage('es-AR')).toBe('es');
        expect(normalizeLanguage('en-GB')).toBe('en');
    });

    it('reports no language for a tag nobody ships', () => {
        expect(normalizeLanguage('fr-FR')).toBeNull();
        expect(normalizeLanguage('')).toBeNull();
        expect(normalizeLanguage(null)).toBeNull();
    });

    it.each([
        ['pt-PT', 'pt-BR'],
        ['fr-FR', 'en'],
    ])('falls back from blocked storage and browser %s to %s', (browser, expected) => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('Storage access denied', 'SecurityError');
        });
        vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(browser);

        expect(readInitialLanguage()).toBe(expected);
    });

    it('normalizes a stored regional language before considering the browser', () => {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'pt-PT');
        vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en');

        expect(readInitialLanguage()).toBe('pt-BR');
    });

    it('prefers the stored choice over the browser', () => {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'es');
        expect(readInitialLanguage()).toBe('es');
    });
});

/** CLDR plural categories an i18next key may end with. */
const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** Splits `results.votes_few` into its base and category; `undefined` otherwise. */
const splitPlural = (key: string): { base: string; category: string } | undefined => {
    const separator = key.lastIndexOf('_');
    const category = key.slice(separator + 1);
    if (separator < 1 || !PLURAL_CATEGORIES.includes(category)) {
        return undefined;
    }
    return { base: key.slice(0, separator), category };
};

/** Bases English defines as plural (`results.votes` for `results.votes_one`). */
const englishKeys = Object.keys(en);
const englishPluralBases = new Set(
    englishKeys.flatMap((key) => {
        const plural = splitPlural(key);
        return plural ? [plural.base] : [];
    })
);

/**
 * Keys a catalog is missing or may not add: every English key is required, and
 * an extra key is only valid as a plural form of an English plural base in a
 * category the catalog's own locale defines (`_few`/`_many` for Russian).
 * Anything else — an invented key, a suffix the locale lacks, or a suffixed
 * ordinary label such as `nav.room_one` — is reported.
 */
const keySetProblems = (catalog: Record<string, string>, locale: string): string[] => {
    const categories = new Set<string>(
        new Intl.PluralRules(locale).resolvedOptions().pluralCategories
    );
    const catalogKeys = Object.keys(catalog);
    const missing = englishKeys.filter((key) => !catalogKeys.includes(key));
    const unexpected = catalogKeys.filter((key) => {
        if (englishKeys.includes(key)) {
            return false;
        }
        const plural = splitPlural(key);
        if (!plural || !englishPluralBases.has(plural.base)) {
            return true;
        }
        return !categories.has(plural.category);
    });
    return [...missing, ...unexpected];
};

describe('dictionaries', () => {
    it('ships a dictionary for every offered language, inline or as a chunk', () => {
        LANGUAGES.forEach((language) => {
            const source = INLINE_DICTIONARIES[language] ? 'inline' : LOCALE_LOADERS[language];
            expect(source, `no dictionary for ${language}`).toBeDefined();
        });
    });

    it('puts exactly one JSON catalog per offered language in assets/locales', () => {
        // Vite resolves the glob, so the assertion needs no Node filesystem types
        // and runs against the same files the bundler sees.
        const catalogs = Object.keys(
            import.meta.glob('../assets/locales/*.json', { eager: true })
        ).map((path) => path.split('/').pop()!.replace('.json', ''));

        expect(catalogs.sort()).toEqual([...LANGUAGES].sort());
    });

    it('keeps everything else out of assets/locales', () => {
        // The folder is excluded from the Sonar scan on the premise that it holds
        // translation data only; a stray module there would be analysed by nobody.
        const entries = Object.keys(
            import.meta.glob('../assets/locales/*', {
                eager: true,
                import: 'default',
                query: '?url',
            })
        );

        expect(entries.length).toBeGreaterThan(0);
        entries.forEach((path) => {
            expect(path.endsWith('.json'), `${path} is not a catalog`).toBe(true);
        });
    });

    it('has a locale module per lazy language, with no missing or unexpected keys', async () => {
        expect(Object.keys(LOCALE_LOADERS)).toEqual(['es']);
        for (const [locale, loader] of Object.entries(LOCALE_LOADERS)) {
            const module = await loader!();
            expect(keySetProblems(module.default, locale), `keys of ${locale}`).toEqual([]);
        }
    });

    it('has no missing or unexpected keys in any inline dictionary', () => {
        for (const [locale, dictionary] of Object.entries(INLINE_DICTIONARIES)) {
            expect(keySetProblems(dictionary ?? {}, locale), `keys of ${locale}`).toEqual([]);
        }
    });

    it('accepts the extra plural forms a locale defines', () => {
        const russian = {
            ...en,
            'results.votes_few': '{{count}} голоса',
            'results.votes_many': '{{count}} голосов',
        };
        expect(keySetProblems(russian, 'ru')).toEqual([]);
        // Japanese has no `one` category; the copied English keys stay valid.
        expect(keySetProblems(en, 'ja')).toEqual([]);
    });

    it('rejects invented keys, undefined suffixes and missing base keys', () => {
        expect(keySetProblems({ ...en, 'ghost.key': 'Ghost' }, 'en')).toEqual(['ghost.key']);
        expect(keySetProblems({ ...en, 'ghost.count_few': 'Ghost' }, 'ru')).toEqual([
            'ghost.count_few',
        ]);
        expect(keySetProblems({ ...en, 'results.votes_few': 'Few' }, 'en')).toEqual([
            'results.votes_few',
        ]);
        // `nav.room` is an ordinary label, not a plural base.
        expect(keySetProblems({ ...en, 'nav.room_one': 'Room' }, 'en')).toEqual(['nav.room_one']);

        const missingVotes = Object.fromEntries(
            Object.entries(en).filter(([key]) => !key.startsWith('results.votes_'))
        );
        expect(keySetProblems(missingVotes, 'en')).toEqual([
            'results.votes_one',
            'results.votes_other',
        ]);
    });

    it('carries a plural form for every key that interpolates a count', () => {
        const pluralBases = Object.keys(en)
            .filter((key) => key.endsWith('_one'))
            .map((key) => key.slice(0, -'_one'.length));

        expect(pluralBases.length).toBeGreaterThan(0);
        pluralBases.forEach((base) => {
            expect(
                en[`${base}_other` as keyof typeof en],
                `${base} has no _other form`
            ).toBeDefined();
        });
    });

    it('gives every key that interpolates a count a plural suffix', () => {
        // Without a suffix, i18next cannot pick a form and `{{count}}` renders the
        // base string: "1 revealed rounds".
        const offenders = Object.entries(en)
            .filter(
                ([key, value]) =>
                    String(value).includes('{{count}}') &&
                    !/_(?:zero|one|two|few|many|other)$/.test(key)
            )
            .map(([key]) => key);

        expect(offenders).toEqual([]);
    });
});

describe('translation', () => {
    it('picks the plural form of the active language', async () => {
        await i18n.changeLanguage('en');
        expect(i18n.t('results.votes', { count: 1 })).toBe('1 vote');
        expect(i18n.t('results.votes', { count: 3 })).toBe('3 votes');

        await i18n.changeLanguage('pt-BR');
        expect(i18n.t('results.votes', { count: 1 })).toBe('1 voto');
        expect(i18n.t('results.votes', { count: 3 })).toBe('3 votos');
    });

    it('interpolates with the library default double-brace syntax', async () => {
        await i18n.changeLanguage('en');
        expect(i18n.t('nav.room', { code: 'ABCD1234' })).toBe('Room: ABCD1234');
        expect(i18n.t('estimation.progress.count', { percent: 50, total: 4, voted: 2 })).toBe(
            '2 of 4 voted (50%)'
        );
    });
});
