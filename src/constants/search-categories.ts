export interface SearchCategory {
  id: string;
  title: string;
  queryParams: string;
  posterUrl?: string;
  gradient?: string;
}

/**
 * Curated Apple TV Search category grid mapped to live YummyAnime catalog filters.
 */
export const SEARCH_CATEGORIES: readonly SearchCategory[] = [
  {
    id: 'ongoing',
    title: 'Онгоинги',
    queryParams: 'status=ongoing&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636986649.jpg',
  },
  {
    id: 'action',
    title: 'Экшен',
    queryParams: 'genres=ekshen&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636690825.jpg',
  },
  {
    id: 'comedy',
    title: 'Комедия',
    queryParams: 'genres=komediya&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636876707.jpg',
  },
  {
    id: 'drama',
    title: 'Драма',
    queryParams: 'genres=drama&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636669301.jpg',
  },
  {
    id: 'movies',
    title: 'Фильмы',
    queryParams: 'types=movie&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636891284.jpg',
  },
  {
    id: 'fantasy',
    title: 'Фэнтези',
    queryParams: 'genres=fentezi&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636885510.jpg',
  },
  {
    id: 'scifi',
    title: 'Фантастика',
    queryParams: 'genres=fantastika&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636691210.jpg',
  },
  {
    id: 'thriller',
    title: 'Триллер',
    queryParams: 'genres=triller&sort=top',
    posterUrl: 'https://static.yani.tv/posters/full/1636691327.jpg',
  },
] as const;

export function findSearchCategory(id?: string): SearchCategory | undefined {
  return SEARCH_CATEGORIES.find((cat) => cat.id === id);
}
