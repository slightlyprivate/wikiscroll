import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { fetchRandomArticles } from '../api';

const WIKI_API_BASE = 'https://en.wikipedia.org/w/api.php';

describe('fetchRandomArticles', () => {
  it('returns an empty excerpt instead of the literal "undefined..." when extract is missing', async () => {
    server.use(
      http.get(WIKI_API_BASE, () => HttpResponse.json({
        query: { pages: { '1': { pageid: 1, title: 'No Extract' } } }
      }))
    );

    const [article] = await fetchRandomArticles(1, { pageKey: 'no-extract-test' });

    expect(article.excerpt).toBe('');
  });

  it('truncates a present extract with an ellipsis', async () => {
    const longExtract = 'x'.repeat(250);
    server.use(
      http.get(WIKI_API_BASE, () => HttpResponse.json({
        query: { pages: { '2': { pageid: 2, title: 'Long', extract: longExtract } } }
      }))
    );

    const [article] = await fetchRandomArticles(1, { pageKey: 'truncate-test' });

    expect(article.excerpt).toBe(longExtract.substring(0, 200) + '...');
  });

  it('caches results per pageKey, hitting the network once for repeated calls', async () => {
    let callCount = 0;
    server.use(
      http.get(WIKI_API_BASE, () => {
        callCount += 1;
        return HttpResponse.json({
          query: { pages: { [`${callCount}`]: { pageid: callCount, title: `Article ${callCount}`, extract: 'content' } } }
        });
      })
    );

    const first = await fetchRandomArticles(1, { pageKey: 'cache-test' });
    const second = await fetchRandomArticles(1, { pageKey: 'cache-test' });

    expect(callCount).toBe(1);
    expect(second).toEqual(first);
  });

  it('does not collide across different pageKeys', async () => {
    let callCount = 0;
    server.use(
      http.get(WIKI_API_BASE, () => {
        callCount += 1;
        return HttpResponse.json({
          query: { pages: { [`${callCount}`]: { pageid: callCount, title: `Article ${callCount}`, extract: 'content' } } }
        });
      })
    );

    const page1 = await fetchRandomArticles(1, { pageKey: 1 });
    const page2 = await fetchRandomArticles(1, { pageKey: 2 });

    expect(callCount).toBe(2);
    expect(page1[0].id).not.toBe(page2[0].id);
  });

  it('bypasses the cache when bypassCache is true, as pull-to-refresh relies on', async () => {
    let callCount = 0;
    server.use(
      http.get(WIKI_API_BASE, () => {
        callCount += 1;
        return HttpResponse.json({
          query: { pages: { [`${callCount}`]: { pageid: callCount, title: `Article ${callCount}`, extract: 'content' } } }
        });
      })
    );

    await fetchRandomArticles(1, { pageKey: 'refresh-test' });
    await fetchRandomArticles(1, { pageKey: 'refresh-test', bypassCache: true });

    expect(callCount).toBe(2);
  });
});
