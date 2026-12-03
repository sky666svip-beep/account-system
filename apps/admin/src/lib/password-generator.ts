const UPPER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER_CHARS = "abcdefghijkmnopqrstuvwxyz";
const DIGIT_CHARS = "23456789";
const SYMBOL_CHARS = "!@#$%&*?";
const ALL_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;

function randomIndex(max: number): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return buffer[0] % max;
  }
  return Math.floor(Math.random() * max);
}

/**
 * 生成符合系统强密码策略的随机密码（默认 14 位，确保含大小写字母、数字与特殊字符且剔除易混淆字符）
 */
export function generateStrongPassword(length = 14): string {
  const safeLength = Math.max(12, Math.min(32, length));
  const chars: string[] = [
    UPPER_CHARS[randomIndex(UPPER_CHARS.length)],
    LOWER_CHARS[randomIndex(LOWER_CHARS.length)],
    DIGIT_CHARS[randomIndex(DIGIT_CHARS.length)],
    SYMBOL_CHARS[randomIndex(SYMBOL_CHARS.length)],
  ];

  while (chars.length < safeLength) {
    chars.push(ALL_CHARS[randomIndex(ALL_CHARS.length)]);
  }

  // Fisher-Yates 洗牌确保字符分布均匀
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    const temp = chars[i];
    chars[i] = chars[j];
    chars[j] = temp;
  }

  return chars.join("");
}
