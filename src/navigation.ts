import { getPermalink, getBlogPermalink, getAsset } from './utils/permalinks';
import site from './data/site.json';

export const headerData = {
  links: [
    { text: '首页', href: getPermalink('/') },
    { text: '博客', href: getBlogPermalink() },
    { text: '作品', href: getPermalink('/works') },
    { text: '相册', href: getPermalink('/gallery') },
    { text: '关于', href: getPermalink('/about') },
  ],
  actions: [{ text: 'GitHub', href: 'https://github.com/xiexuanbd', target: '_blank' }],
};

export const footerData = {
  links: [
    {
      title: 'IvanXie',
      links: [
        { text: '作品', href: getPermalink('/works') },
        { text: '相册', href: getPermalink('/gallery') },
      ],
    },
    {
      title: '站点',
      links: [
        { text: '博客', href: getBlogPermalink() },
        { text: '关于', href: getPermalink('/about') },
      ],
    },
  ],
  secondaryLinks: [
    { text: 'Terms', href: getPermalink('/terms') },
    { text: 'Privacy', href: getPermalink('/privacy') },
  ],
  socialLinks: [
    { ariaLabel: 'RSS', icon: 'tabler:rss', href: getAsset('/rss.xml') },
    { ariaLabel: 'Github', icon: 'tabler:brand-github', href: 'https://github.com/xiexuanbd' },
  ],
  footNote: site.footerNote,
};
