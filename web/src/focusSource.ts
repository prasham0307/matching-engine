// Marks on <html> whether focus last came from the pointer, so that tabs and buttons show their
// focus outline only for keyboard focus (see :focus-visible in styles.css). Tab moves focus by
// keyboard, so it clears the mark; other keys act on what is already focused and leave it.
export function trackFocusSource(): void {
  const root = document.documentElement;
  window.addEventListener('pointerdown', () => (root.dataset.focusSource = 'pointer'), true);
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Tab') delete root.dataset.focusSource;
    },
    true,
  );
}
