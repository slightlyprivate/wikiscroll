import { describe, it, expect, vi, beforeEach, afterEach, MockedFunction } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../../Common/ToastContext';
import FeedContainer from '../FeedContainer';
import { fetchRandomArticles, fetchArticlesByCategory } from '../../../services/api';
import type { WikiArticle } from '../../../services/api';

// Mock the API module
vi.mock('../../../services/api', () => ({
  fetchRandomArticles: vi.fn(),
  fetchArticlesByCategory: vi.fn(),
}));

const mockArticles: WikiArticle[] = [
  {
    id: 1,
    title: 'Article 1',
    excerpt: 'Excerpt 1...',
    thumbnail: 'image1.jpg',
  },
  {
    id: 2,
    title: 'Article 2',
    excerpt: 'Excerpt 2...',
    thumbnail: 'image2.jpg',
  },
  // Add duplicate article with same ID but different content
  {
    id: 1,
    title: 'Article 1 Updated',
    excerpt: 'Updated excerpt...',
    thumbnail: 'image1_updated.jpg',
  },
];

// Create wrapper with providers
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
        staleTime: 0,
        refetchOnWindowFocus: false,
        refetchOnMount: false,
        refetchOnReconnect: false
      },
    },
  });

  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
};

describe('FeedContainer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders loading state initially', async () => {
    vi.useFakeTimers();
    (fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>).mockImplementation(() => 
      new Promise(resolve => setTimeout(() => resolve(mockArticles), 1000))
    );

    const { container } = render(<FeedContainer />, { wrapper: createWrapper() });

    expect(screen.getAllByTestId('article-skeleton')).toHaveLength(3);
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    
    vi.useRealTimers();
  });

  it('renders articles after loading', async () => {
    (fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>).mockResolvedValueOnce(mockArticles);
    
    render(<FeedContainer />, { wrapper: createWrapper() });
    
    await waitFor(() => {
      expect(fetchRandomArticles).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Article 1 Updated')).toBeInTheDocument();
      expect(screen.getByText('Article 2')).toBeInTheDocument();
    });
  });

  it('handles pull-to-refresh gesture', async () => {
    const initialArticles = [...mockArticles];
    const refreshedArticles = [
      { id: 3, title: 'New Article', excerpt: 'New excerpt...', thumbnail: 'new.jpg' },
      ...mockArticles
    ];

    const mockFetchRandomArticles = fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>;
    // Fallback below the queued responses ensures any extra calls (e.g. the
    // preload-next-page effect) return a valid array instead of undefined.
    mockFetchRandomArticles.mockResolvedValue(refreshedArticles);
    mockFetchRandomArticles.mockResolvedValueOnce(initialArticles);

    render(<FeedContainer />, { wrapper: createWrapper() });

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getByText('Article 1 Updated')).toBeInTheDocument();
    });

    const feed = screen.getByRole('feed');
    Object.defineProperty(feed, 'scrollTop', { configurable: true, value: 0 });

    const callsBeforeRefresh = mockFetchRandomArticles.mock.calls.length;

    // Simulate pull-to-refresh
    await act(async () => {
      fireEvent.touchStart(feed, { touches: [{ clientY: 0 }] });
      fireEvent.touchMove(feed, { touches: [{ clientY: 150 }] });
      fireEvent.touchEnd(feed);
    });

    // Verify refresh state and new content
    await waitFor(() => {
      expect(screen.getByText('New Article')).toBeInTheDocument();
      expect(mockFetchRandomArticles.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    });
  });

  it('handles scroll-based pagination', async () => {
    const mockFetchRandomArticles = fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>;
    // Three unique articles so the preload-next-page effect (which fires
    // whenever fewer than 2 articles remain past the current scroll
    // position) does not auto-fire at the initial scrollTop of 0 - only an
    // actual scroll event should trigger the next page fetch below.
    const initialArticles = [
      { id: 10, title: 'Article A', excerpt: 'Excerpt A...', thumbnail: 'a.jpg' },
      { id: 11, title: 'Article B', excerpt: 'Excerpt B...', thumbnail: 'b.jpg' },
      { id: 12, title: 'Article C', excerpt: 'Excerpt C...', thumbnail: 'c.jpg' },
    ];
    const page2Articles = [
      { id: 13, title: 'Article D', excerpt: 'Excerpt D...', thumbnail: 'd.jpg' }
    ];
    // Fallback keeps any additional pagination calls bounded and valid.
    mockFetchRandomArticles.mockResolvedValue(page2Articles);
    mockFetchRandomArticles.mockResolvedValueOnce(initialArticles);

    render(<FeedContainer />, { wrapper: createWrapper() });

    // Wait for initial load and confirm no page has preloaded yet.
    await waitFor(() => {
      expect(screen.getByText('Article C')).toBeInTheDocument();
    });
    expect(mockFetchRandomArticles).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Article D')).not.toBeInTheDocument();

    const feed = screen.getByRole('feed');

    // Scroll past the infinite-scroll threshold (scrollHeight - scrollTop -
    // clientHeight < 200).
    await act(async () => {
      Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 3000 });
      Object.defineProperty(feed, 'clientHeight', { configurable: true, value: 768 });
      Object.defineProperty(feed, 'scrollTop', { configurable: true, value: 2200 });
      fireEvent.scroll(feed);
    });

    // Wait for the next page to be fetched and rendered
    await waitFor(() => {
      expect(screen.getByText('Article D')).toBeInTheDocument();
    });
  });

  it('stops interest-based pagination once a category has no continuation token', async () => {
    localStorage.setItem('userPreferences', JSON.stringify({
      interests: [{ name: 'Science', addedAt: Date.now() }]
    }));

    const mockFetchArticlesByCategory = fetchArticlesByCategory as MockedFunction<typeof fetchArticlesByCategory>;
    // A category with no more members returns no continuation token at all -
    // pagination for that category must stop rather than loop.
    mockFetchArticlesByCategory.mockResolvedValue({
      articles: [
        { id: 20, title: 'Science Article 1', excerpt: 'Excerpt...', thumbnail: 'x.jpg' },
        { id: 21, title: 'Science Article 2', excerpt: 'Excerpt...', thumbnail: 'y.jpg' },
      ],
      continuation: undefined,
    });

    render(<FeedContainer />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Science Article 2')).toBeInTheDocument();
    });

    // Give the preload-next-page effect a chance to misfire before asserting
    // the fetch count stayed bounded.
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(mockFetchArticlesByCategory).toHaveBeenCalledTimes(1);
  });

  it('does not resume a stale continuation token for a different interest after a remount', async () => {
    localStorage.setItem('userPreferences', JSON.stringify({
      interests: [
        { name: 'Science', addedAt: Date.now() },
        { name: 'History', addedAt: Date.now() },
      ]
    }));

    const mockFetchArticlesByCategory = fetchArticlesByCategory as MockedFunction<typeof fetchArticlesByCategory>;
    const randomSpy = vi.spyOn(Math, 'random');

    // A single QueryClient shared across mount/unmount/remount, so cached
    // pages genuinely survive the remount the way they do inside <App>
    // switching sections - unlike createWrapper(), which mints a fresh
    // client per render and would mask this.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          refetchOnWindowFocus: false,
          refetchOnMount: false,
          refetchOnReconnect: false,
        },
      },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    );

    randomSpy.mockReturnValueOnce(0.1); // picks index 0: 'Science'
    mockFetchArticlesByCategory.mockResolvedValueOnce({
      articles: [
        { id: 30, title: 'Science Article 1', excerpt: 'Excerpt...', thumbnail: 'x.jpg' },
        { id: 31, title: 'Science Article 2', excerpt: 'Excerpt...', thumbnail: 'y.jpg' },
        { id: 32, title: 'Science Article 3', excerpt: 'Excerpt...', thumbnail: 'z.jpg' },
      ],
      continuation: 'science-continuation-token',
    });

    const { unmount } = render(<FeedContainer />, { wrapper });
    await waitFor(() => {
      expect(screen.getByText('Science Article 3')).toBeInTheDocument();
    });
    unmount();

    randomSpy.mockReturnValueOnce(0.9); // picks index 1: 'History'
    mockFetchArticlesByCategory.mockResolvedValueOnce({
      articles: [
        { id: 40, title: 'History Article 1', excerpt: 'Excerpt...', thumbnail: 'h.jpg' },
      ],
      continuation: undefined,
    });

    render(<FeedContainer />, { wrapper });

    // Without activeInterest in the query key, the remount would resolve to
    // the same cached query as before and show the stale Science articles
    // instead of ever fetching History.
    await waitFor(() => {
      expect(screen.getByText('History Article 1')).toBeInTheDocument();
    });

    // The fresh query for History must start from an empty continuation
    // token, not Science's.
    expect(mockFetchArticlesByCategory).toHaveBeenLastCalledWith('History', undefined);

    randomSpy.mockRestore();
  });

  it('maintains accessibility during loading and interaction', async () => {
    (fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>).mockResolvedValueOnce(mockArticles);
    
    render(<FeedContainer />, { wrapper: createWrapper() });

    // Check loading state
    expect(screen.getByRole('feed')).toHaveAttribute('aria-busy', 'true');

    // Wait for content and check final state
    await waitFor(() => {
      const feed = screen.getByRole('feed');
      expect(feed).toHaveAttribute('aria-busy', 'false');
      
      const articles = screen.getAllByRole('article');
      expect(articles.length).toBeGreaterThan(0);
      articles.forEach(article => {
        expect(article).toHaveAttribute('aria-label');
        expect(article).toHaveAttribute('aria-describedby');
      });
    });
  });

  it('handles errors gracefully', async () => {
    (fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>)
      .mockRejectedValueOnce(new Error('API Error'));

    render(<FeedContainer />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Failed to Load Articles')).toBeInTheDocument();
      expect(screen.getByText(/We couldn't load the articles/)).toBeInTheDocument();
    });
  });

  it('ensures articles are unique by ID', async () => {
    (fetchRandomArticles as MockedFunction<() => Promise<WikiArticle[]>>)
      .mockResolvedValueOnce(mockArticles);

    render(<FeedContainer />, { wrapper: createWrapper() });
    
    await waitFor(() => {
      // Only latest version should be shown
      expect(screen.getByText('Article 1 Updated')).toBeInTheDocument();
      expect(screen.queryByText('Article 1')).not.toBeInTheDocument();
      expect(screen.getByText('Article 2')).toBeInTheDocument();
      
      const articles = screen.getAllByRole('article');
      expect(articles).toHaveLength(2);
    });
  });
});