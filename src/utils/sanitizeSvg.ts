/**
 * Restricts uploaded SVG markup to static vector content supported by Fabric.
 * It removes executable elements, event handlers and external resource links.
 */
export function sanitizeSvgMarkup(markup: string): string {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    throw new Error('Este navegador no puede procesar archivos SVG.');
  }
  if (markup.length > 5_000_000) throw new Error('El SVG supera el límite de 5 MB.');

  const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (document.querySelector('parsererror')) throw new Error('El archivo no contiene un SVG válido.');
  const root = document.documentElement;
  if (root.localName.toLowerCase() !== 'svg') throw new Error('El archivo no contiene un SVG válido.');

  const blockedElements = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video']);
  [root, ...Array.from(root.querySelectorAll('*'))].forEach((element) => {
    if (blockedElements.has(element.localName.toLowerCase())) {
      element.remove();
      return;
    }
    if (element.localName.toLowerCase() === 'style' && /@import|expression\s*\(|url\s*\(\s*['"]?(?!#)/i.test(element.textContent ?? '')) {
      element.remove();
      return;
    }
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith('on')) {
        element.removeAttribute(attribute.name);
        return;
      }
      if ((name === 'href' || name.endsWith(':href')) && value && !value.startsWith('#')) {
        element.removeAttribute(attribute.name);
        return;
      }
      if (/expression\s*\(|@import|url\s*\(\s*['"]?(?!#)/i.test(value)) {
        element.removeAttribute(attribute.name);
      }
    });
  });

  return new XMLSerializer().serializeToString(root);
}
