// 첫 화면이 그려지기 전에 테마를 정한다.
document.documentElement.dataset.theme = localStorage.getItem('meow-theme') || 'white';
