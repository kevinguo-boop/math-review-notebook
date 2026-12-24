'use strict';

// 公开读取同一份题库。写权限由 GitHub 根据管理员的令牌和仓库权限验证。
class OnlineBook {
  #token = '';
  #sha = '';
  #saving = false;
  #repository;

  constructor(repository) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('无效的题库仓库。');
    this.#repository = repository;
    this.managing = new URLSearchParams(location.search).get('manage') === '1';
  }

  get unlocked() { return Boolean(this.#token); }
  get #path() { return `repos/${this.#repository}/contents/book.json`; }

  async #api(path, token, options = {}) {
    const response = await fetch(`https://api.github.com/${path}`, {
      ...options,
      headers: {Accept:'application/vnd.github+json', Authorization:`Bearer ${token}`, ...options.headers},
      cache:'no-store', redirect:'error'
    });
    if (response.status === 409 || (options.method === 'PUT' && response.status === 422)) {
      throw new Error('保存冲突。请备份当前修改，重新打开管理页后再合并。');
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new Error('GitHub 未授权这项操作。请检查令牌是否有效并拥有此仓库的内容读写权限。');
    }
    if (!response.ok) throw new Error('GitHub 暂时无法响应，请稍后重试。');
    return response.json();
  }

  async unlock(token) {
    if (!this.managing) throw new Error('请打开管理页。');
    const account = await this.#api('user', token);
    if (account.login.toLowerCase() !== this.#repository.split('/')[0].toLowerCase()) {
      throw new Error('请使用此题库仓库所有者的 GitHub 账号。');
    }
    const file = await this.#api(`${this.#path}?ref=main`,token,{headers:{Accept:'application/vnd.github.object+json'}});
    if (file.type !== 'file' || !file.sha) throw new Error('无法读取题库，请先检查仓库中的 book.json。');
    const blob = file.encoding === 'none' ? await this.#api(`repos/${this.#repository}/git/blobs/${file.sha}`,token) : file;
    if (blob.encoding !== 'base64') throw new Error('题库文件的格式有误。');
    const book = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(blob.content), byte => byte.charCodeAt(0))));
    this.#token = token;
    this.#sha = file.sha;
    return book;
  }

  async read() {
    // 缓存隔离确保读到主分支最近的题库，免等网页代码重新构建。
    const url = `https://raw.githubusercontent.com/${this.#repository}/main/book.json?t=${Date.now()}`;
    const response = await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(9000)});
    if (!response.ok) throw new Error('暂时无法同步题库。');
    return response.json();
  }

  async save(questions) {
    if (!this.unlocked) throw new Error('请先解锁管理页面。');
    if (this.#saving) throw new Error('上一项修改正在保存，请稍候。');
    this.#saving = true;
    try {
      const published = questions.map(({originalImages,...question}) => question);
      const bytes = new TextEncoder().encode(JSON.stringify({version:1,questions:published}));
      if (bytes.length >= 100 * 1024 * 1024) throw new Error('题库超过 GitHub 的单文件上限，请缩小图片或移除较大的附件。');
      let binary = '';
      for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
      const updated = await this.#api(this.#path,this.#token,{
        method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({branch:'main',message:'Update wrong-question notebook',sha:this.#sha,content:btoa(binary)})
      });
      this.#sha = updated.content.sha;
      return published;
    } finally { this.#saving = false; }
  }
}
