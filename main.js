const axios = require("axios");
const fs = require("fs");
const fsp = require("fs/promises");
const chalk = require("chalk");
const CFonts = require("cfonts");
const { HttpsProxyAgent } = require("https-proxy-agent");
const Table = require("cli-table3");

const config = require("./config.json");

// Banner
CFonts.say("RISE Faucet Bot", {
  font: "block",
  align: "center",
  colors: ["cyan", "blue"],
});
console.log(chalk.gray("Cloudflare Turnstile • Anti-Captcha • Multi-wallet • Proxy per wallet\n"));

const wallets = fs.readFileSync("wallets.txt", "utf-8").trim().split("\n").filter(x => x);
const proxies = fs.existsSync("proxies.txt") ? fs.readFileSync("proxies.txt", "utf-8").trim().split("\n").filter(x => x) : [];
const resultFile = "result.json";
if (!fs.existsSync(resultFile) || fs.readFileSync(resultFile, "utf-8").trim() === "") {
  fs.writeFileSync(resultFile, "[]");
}


const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function makeClient(proxy) {
  const headers = {
    "content-type": "application/json",
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36",
    "origin": config.websiteURL,
    "referer": config.websiteURL,
  };
  if (proxy) {
    try {
      const agent = new HttpsProxyAgent(proxy);
      return axios.create({ headers, timeout: config.timeoutMs, httpsAgent: agent });
    } catch (e) {
      console.log(chalk.red(`Proxy error: ${e.message}, lanjut tanpa proxy`));
    }
  }
  return axios.create({ headers, timeout: config.timeoutMs });
}

async function solveCaptcha() {
  try {
    const create = await axios.post("https://api.anti-captcha.com/createTask", {
      clientKey: config.antiCaptchaApiKey,
      task: {
        type: "TurnstileTaskProxyless",
        websiteURL: config.websiteURL,
        websiteKey: config.sitekey
      }
    });

    if (create.data.errorId !== 0) throw new Error(create.data.errorDescription);
    const taskId = create.data.taskId;
    console.log(chalk.blue(`[*] Captcha task dibuat: ${taskId}`));

    while (true) {
      await sleep(5000);
      const res = await axios.post("https://api.anti-captcha.com/getTaskResult", {
        clientKey: config.antiCaptchaApiKey,
        taskId
      });
      if (res.data.status === "ready") {
        console.log(chalk.green("[*] Captcha solved ✅"));
        return res.data.solution.token;
      }
    }
  } catch (err) {
    console.log(chalk.red(`[Captcha Error] ${err.message}`));
    return null;
  }
}

async function getActiveTokens(client) {
  try {
    const res = await client.get(config.faucetApiBase + config.tokensPath);
    const tokens = res.data.tokens.filter(t => t.active);

    // tampilkan tabel faucet balance
    const table = new Table({
      head: ["Token", "Balance", "Per Claim"],
      colWidths: [20, 20, 20]
    });
    tokens.forEach(t => {
      table.push([t.symbol, t.balance, t.standardAmount]);
    });
    console.log(chalk.magenta("\n=== Faucet Balance ==="));
    console.log(table.toString());

    return tokens;
  } catch (e) {
    console.log(chalk.red("Gagal mengambil daftar token: " + e.message));
    return [];
  }
}

async function claim(wallet, token, proxy) {
  const client = makeClient(proxy);
  const captcha = await solveCaptcha();
  if (!captcha) return { success: false, message: "captcha failed" };

  try {
    const res = await client.post(config.faucetApiBase + config.claimPath, {
      address: wallet,
      tokens: [token.symbol],
      turnstileToken: captcha
    });
    return { success: true, data: res.data };
  } catch (e) {
    return { success: false, message: e.response?.data || e.message };
  }
}

async function runOnePass() {
  console.log(chalk.magenta(`\n=== Mulai klaim ${wallets.length} wallet ===`));
  for (let i = 0; i < wallets.length; i++) {
    const wallet = wallets[i];
    const proxy = proxies.length ? proxies[i % proxies.length] : null;
    console.log(chalk.white(`\n[${i + 1}/${wallets.length}] Wallet: ${wallet}`));
    if (proxy) console.log(chalk.gray(`Proxy: ${proxy}`));

    const client = makeClient(proxy);
    const tokens = await getActiveTokens(client);

    for (const token of tokens) {
      console.log(chalk.yellow(`\n→ Claim ${token.symbol} (${token.standardAmount})`));
      const result = await claim(wallet, token, proxy);

      let history = JSON.parse(fs.readFileSync(resultFile, "utf-8"));
      history.push({ wallet, proxy, token: token.symbol, result, time: new Date().toISOString() });
      await fsp.writeFile(resultFile, JSON.stringify(history, null, 2));

      if (result.success) {
        console.log(chalk.green(`[SUCCESS] ${wallet} → ${token.symbol} → ${JSON.stringify(result.data)}`));
      } else {
        console.log(chalk.red(`[FAILED] ${wallet} → ${token.symbol} → ${JSON.stringify(result.message)}`));
      }

      await sleep(config.delayPerWalletSec * 1000);
    }
  }
  console.log(chalk.yellow("\nSelesai satu putaran ✅"));
}

(async function main() {
  do {
    await runOnePass();
    if (!config.loopEnabled) break;
    console.log(chalk.cyan(`Menunggu ${config.loopEveryHours} jam sebelum run berikutnya...`));
    await sleep(config.loopEveryHours * 60 * 60 * 1000);
  } while (true);
})();