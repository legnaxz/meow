// 첫 화면이 그려지기 전에 테마를 정한다. 이름은 herdr의 테마 이름을 따른다.
(() => {
  const saved = localStorage.getItem('meow-theme');
  document.documentElement.dataset.theme = ['catppuccin', 'tokyo-night', 'gruvbox', 'catppuccin-latte'].includes(saved) ? saved : 'catppuccin';
})();
