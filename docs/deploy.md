# SecondTake 部署指南（阿里云）

部署分两步：**A. 推到 GitHub 公开仓库**，**B. 在阿里云服务器运行 + 开放公网访问**。

---

## A 段：推送代码到 GitHub（公开仓库）

> ⚠️ 你的 GitHub 仓库：`https://github.com/Yukishirosuki/AI_Interviewer.git`（已是 public，且已有上一个版本）。

在**本地**执行：

```bash
cd /c/Users/35579/Desktop/interview
git add public/app.js public/index.html public/style.css
git commit -m "升级：底部三栏(练习/总结/回顾) + 暖橘色美工 + SecondTake品牌名"
git push origin master
```

> 若提示登录，用 GitHub 账号登录（HTTPS），或改用 SSH。
> 确认推送成功后，仓库里会增加这 3 个文件的更新。

---

## B 段：阿里云服务器运行 + 公网访问

### B0. 前置准备

在你的阿里云上：
- 安装 **Node.js 18+**（Debian/Ubuntu）：
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
  node -v   # 确认 >= 18
  ```
- 安装 **git**：`sudo apt-get install -y git`

### B1. 克隆仓库到服务器

```bash
cd ~
git clone https://github.com/Yukishirosuki/AI_Interviewer.git
cd AI_Interviewer
npm install
```

### B2. 配置环境变量（关键：服务器上的 key）

在服务器项目根目录创建 `.env`：

```bash
cd ~/AI_Interviewer
cat > .env <<'EOF'
ANTHROPIC_API_KEY=sk-ant-你的Claude-key
DASHSCOPE_API_KEY=sk-ws-你的DashScope-key
DIAG_MODEL=claude-sonnet-4-6
ASR_PROVIDER=webspeech
PORT=3000
EOF
```

> 把这个 `.env` 里的 key 填成你本机 `.env` 里的真实值（`cat 本机.env` 查看）。
> 注意：**`.env` 已被 gitignore，不会随代码上传**，所以在服务器上要手动创建这个文件。

### B3. 用 pnpm/PM2 守护运行（推荐 PM2）

```bash
# 安装 PM2 全局
sudo npm install -g pm2

# 启动
cd ~/AI_Interviewer
pm2 start server/index.js --name secondtake
pm2 save

# 开机自启
pm2 startup
# 把上面命令输出的那条 sudo env ... 命令复制执行一遍
```

验证：
```bash
curl -s http://localhost:3000/   # 返回 HTML 即成功
```

### B4. 开放公网访问（安全组 + 可选域名）

1. **阿里云控制台 → 安全组**：确认放行 **TCP 3000** 端口（入方向）。如果你用弹性公网 IP，还需要在 ECS 实例上绑定公网 IP。

2. 公网地址：`http://你的服务器公网IP:3000`

3. **验证**：浏览器访问 `http://公网IP:3000`，能看到 SecondTake 页面即成功。

4. **（给评委的）2 个 SSH 公钥**：把题目要求的那 2 个公钥加到你服务器的 `~/.ssh/authorized_keys`，让评委能登录查看运行环境。

---

## 常见问题

- **诊断报 401/超时**：`.env` 里 key 写错或没配。`pm2 logs secondtake` 看报错。
- **TTS 不响**：`DASHSCOPE_API_KEY` 未开通 qwen-tts，或网络不通。诊断功能不受影响。
- **端口被占用**：改 `.env` 里 `PORT`，并同步改安全组。
- **pm2 重启不生效**：改代码后 `pm2 restart secondtake`。
