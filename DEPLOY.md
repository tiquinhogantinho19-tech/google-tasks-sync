# 免费上线与手机/电脑实时互通指南（约 5 分钟）

整套方案 **0 元成本、不用买服务器**，部署完成后无论手机用流量还是电脑连 Wi-Fi，打开即可实时同步。

---

## 第一步：创建免费 Supabase 云端数据库（2 分钟）

1. 打开 [supabase.com](https://supabase.com) 并用 GitHub 账号免费登录，点击 **New project** 新建一个项目（区域建议选 **Singapore** 或 **Tokyo**，国内访问延迟较低）。
2. 项目初始化好后，在左侧菜单点 **SQL Editor** → **New query**。
3. 复制本项目里的 `supabase/schema.sql` 全部内容粘贴进去，点击 **Run** 执行（看到 `Success` 即建表、权限隔离、实时推送全部配置完毕）。
4. 推荐关闭注册邮件验证（个人自用更丝滑）：
   - 左侧 **Authentication** → **Providers** → **Email** → 关掉 **Confirm email** → **Save**。
5. 获取你的两项公开连接信息：
   - 左侧 **Project Settings** → **API**
   - 复制 **Project URL**（形如 `https://xxxxxx.supabase.co`）
   - 复制 **anon public** key（形如 `eyJhbG...`）

> 说明：`anon public` key 是前端公开密钥，安全性由我们刚刚执行的 RLS 策略保证——每个账号只能读写自己登录后的任务数据。

---

## 第二步：免费托管前端网页（2 分钟，任选其一）

先把本项目推送到你的 GitHub 仓库（也可以私有仓库），然后任选下面一个平台导入：

### 推荐 A：Cloudflare Pages（全球免费，无需绑卡）
1. 打开 [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选择本项目仓库，构建配置填：
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
3. 在 **Environment variables** 里添加两项（填入第一步复制的值）：
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. 点击 **Save and Deploy**，1 分钟后拿到你的专属 HTTPS 网址！

### 推荐 B：腾讯云 EdgeOne Pages / Netlify / Vercel
- 构建命令同样是 `npm run build`，输出目录 `dist`，填入同样的两个环境变量即可。
- **国内网络提示**：如果只用默认域名，腾讯云 EdgeOne Pages 在国内直连速度最快；Cloudflare Pages / Vercel 绑一个自己的域名后访问体验也很好。

> 不想写环境变量？也可以直接部署空白静态页面，打开网页后点右上角「本地模式 · 配置云同步」粘贴 URL 和 Key，再点「复制手机一键配置链接」发给手机点开就行。

---

## 第三步：手机添加到主屏幕（像原生 App 一样用）

用手机打开你部署好的 HTTPS 网址，用同一个邮箱账号登录，然后：

- **iPhone (Safari)**：点击底部中间的 **分享按钮** → 下滑点 **添加到主屏幕** → 添加。
- **Android (Chrome / Edge / 系统浏览器)**：点击右上角菜单 **⋮** → 点击 **安装应用** 或 **添加到主屏幕**。

添加后手机桌面会出现蓝底白勾的「日程清单」图标，点开即全屏无浏览器地址栏运行，和电脑端实时双向同步。

---

## 小贴士：防止 Supabase 免费版休眠

Supabase 免费版如果连续 **7 天完全没有任何访问** 会自动暂停项目（在控制台点一下 Restore 就能恢复，数据不丢）。只要你平时手机或电脑每周打开一次就会自动保持活跃。
