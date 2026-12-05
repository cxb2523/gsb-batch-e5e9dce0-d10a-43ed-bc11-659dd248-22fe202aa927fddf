import { defineConfig } from 'vite';

// Three pages: movie listing → showtimes → seat selection
export default defineConfig({
  build: {
    rollupOptions: {
      input: { main: 'index.html', shows: 'shows.html', movies: 'movies.html' },
    },
  },
});
