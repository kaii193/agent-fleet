export const VISIBLE_TEXT_TOOLS = `
  const isShown = (element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getClientRects().length > 0;
  const textNodesOf = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.data.trim() && isShown(walker.currentNode.parentElement)) nodes.push(walker.currentNode);
    return nodes;
  };
`;

export const CONTRAST_TOOLS = `
  const parse = (color) => {
    const numbers = color.match(/-?[\\d.]+(?:e-?\\d+)?/g).map(Number);
    const scale = color.startsWith("color(") ? 255 : 1;
    return { rgb: numbers.slice(0, 3).map((value) => value * scale), alpha: numbers[3] ?? 1 };
  };
  const over = (top, bottom) => bottom.map((value, index) => top.rgb[index] * top.alpha + value * (1 - top.alpha));
  const backgroundOf = (element) => {
    const layers = [];
    for (let current = element; current; current = current.parentElement) {
      const layer = parse(getComputedStyle(current).backgroundColor);
      layers.unshift(layer);
      if (layer.alpha === 1) break;
    }
    return layers.reduce((below, layer) => over(layer, below), [255, 255, 255]);
  };
  const luminance = (rgb) => { const [r, g, b] = rgb.map((value) => { const share = value / 255; return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrastOf = (element, pseudo) => {
    const background = backgroundOf(element);
    const [high, low] = [luminance(over(parse(getComputedStyle(element, pseudo).color), background)), luminance(background)].sort((left, right) => right - left);
    return (high + 0.05) / (low + 0.05);
  };
`;
