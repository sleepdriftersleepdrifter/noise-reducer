import CssBaseline from '@mui/material/CssBaseline';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

const theme = createTheme({
  cssVariables: true,
  // Follows the device's light or dark setting.
  colorSchemes: {
    light: { palette: { primary: { main: '#00695c' } } },
    dark: { palette: { primary: { main: '#80cbc4' } } },
  },
  typography: { button: { textTransform: 'none' } },
});

createRoot(document.getElementById('root')!).render(
  <ThemeProvider theme={theme}>
    <CssBaseline />
    <App />
  </ThemeProvider>,
);

if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js').catch(() => {});
