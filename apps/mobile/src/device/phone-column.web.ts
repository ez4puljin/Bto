/** How wide the staff app stands in a computer's window: the widest a phone's screen gets. */
const COLUMN = 480;
/** A computer: a wide window worked with a mouse. A phone or a tablet keeps its whole screen. */
const COMPUTER = '(min-width: 768px) and (hover: hover) and (pointer: fine)';

/**
 * The staff app on a computer (`staff.bto.mn` in the office's Chrome): its screens are drawn for a
 * phone, and stretched over a whole monitor a row's name and its number stood a metre apart. The
 * page becomes a phone-wide column in the window's middle (`public/index.html`, `.phone-column`),
 * and the screens are told that width, so a grid counts its columns for it.
 */
export function standAsPhoneColumn(): void {
  const computer = window.matchMedia(COMPUTER);
  const root = document.documentElement;
  const apply = () => root.classList.toggle('phone-column', computer.matches);
  apply();
  computer.addEventListener('change', apply);

  // `useWindowDimensions` reads the visual viewport; the column is the app's whole window.
  const viewport = window.visualViewport;
  if (!viewport) return;
  Object.defineProperty(viewport, 'width', {
    configurable: true,
    get: () => {
      const real = Reflect.get<VisualViewport, 'width'>(
        VisualViewport.prototype,
        'width',
        viewport,
      );
      return computer.matches ? Math.min(real, COLUMN) : real;
    },
  });
}
