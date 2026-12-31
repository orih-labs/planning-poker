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

/**
 * Base keys of a catalog: a plural suffix the locale actually defines
 * (`_few`/`_many` for Russian, Polish or Arabic) is stripped so the key
 * compares equal to its English base. A suffix the locale does not define
 * stays in the key and fails the comparison.
 */
const baseKeys = (catalog: Record<string, string>, locale: string): string[] => {
    const categories = new Set<string>(
        new Intl.PluralRules(locale).resolvedOptions().pluralCategories
    );
    const bases = Object.keys(catalog).map((key) => {
        const separator = key.lastIndexOf('_');
        return separator > 0 && categories.has(key.slice(separator + 1))
            ? key.slice(0, separator)
            : key;
    });
    return [...new Set(bases)].sort();
};

const englishBaseKeys = baseKeys(en, 'en');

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

    it('has a locale module per lazy language, with the same base keys as English', async () => {
        expect(Object.keys(LOCALE_LOADERS)).toEqual(['es']);
        for (const [locale, loader] of Object.entries(LOCALE_LOADERS)) {
            const module = await loader!();
            expect(baseKeys(module.default, locale), `base keys of ${locale}`).toEqual(
                englishBaseKeys
            );
        }
    });

    it('has the same base keys in every inline dictionary', () => {
        for (const [locale, dictionary] of Object.entries(INLINE_DICTIONARIES)) {
            expect(baseKeys(dictionary ?? {}, locale), `base keys of ${locale}`).toEqual(
                englishBaseKeys
            );
        }
    });

    it('accepts the extra plural forms a locale defines', () => {
        const russian = {
            ...en,
            'results.votes_few': '{{count}} голоса',
            'results.votes_many': '{{count}} голосов',
        };
        expect(baseKeys(russian, 'ru')).toEqual(englishBaseKeys);
    });

    it('rejects an invented key, a suffix the locale does not define and a missing base key', () => {
        expect(baseKeys({ ...en, 'ghost.key': 'Ghost' }, 'en')).not.toEqual(englishBaseKeys);
        expect(baseKeys({ ...en, 'ghost.count_few': 'Ghost' }, 'ru')).not.toEqual(englishBaseKeys);
        expect(baseKeys({ ...en, 'results.votes_few': 'Few' }, 'en')).not.toEqual(englishBaseKeys);

        const missingVotes = Object.fromEntries(
            Object.entries(en).filter(([key]) => !key.startsWith('results.votes_'))
        );
        expect(baseKeys(missingVotes, 'en')).not.toEqual(englishBaseKeys);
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
