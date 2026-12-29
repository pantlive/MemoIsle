export const TARGET_SAMPLE_RATE = 16_000;

const HALF_TAPS = 16;
const PHASES = 256;

/**
 * 流式重采样到 16 kHz。
 *
 * 用加窗 sinc 低通后再抽取：直接抽点会把 8 kHz 以上的声音折叠进语音频段，影响识别。
 */
export class StreamingResampler {
  private readonly step: number;
  private readonly radius: number;
  private readonly kernel: Float32Array;
  private buffer: Float32Array<ArrayBuffer>;
  /** 下一个输出点在 buffer 中的位置。 */
  private position: number;

  constructor(inputRate: number) {
    this.step = inputRate / TARGET_SAMPLE_RATE;
    const scale = Math.max(1, this.step);
    this.radius = Math.ceil(HALF_TAPS * scale);
    const width = this.radius * 2;
    this.kernel = new Float32Array(PHASES * width);
    const cutoff = 0.92 / scale;
    for (let phase = 0; phase < PHASES; phase += 1) {
      let sum = 0;
      for (let tap = 0; tap < width; tap += 1) {
        const distance = tap - this.radius + 1 - phase / PHASES;
        const x = Math.PI * distance * cutoff;
        const sinc = x === 0 ? 1 : Math.sin(x) / x;
        const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / (this.radius + 1));
        this.kernel[phase * width + tap] = sinc * window;
        sum += sinc * window;
      }
      for (let tap = 0; tap < width; tap += 1) {
        this.kernel[phase * width + tap] /= sum;
      }
    }
    // 开头补零，使第一个输出点对齐第一个输入点。
    this.buffer = new Float32Array(this.radius);
    this.position = this.radius;
  }

  push(input: Float32Array): Float32Array<ArrayBuffer> {
    const data = new Float32Array(this.buffer.length + input.length);
    data.set(this.buffer);
    data.set(input, this.buffer.length);
    const width = this.radius * 2;
    const output: number[] = [];
    let position = this.position;
    while (Math.floor(position) + this.radius + 1 < data.length) {
      let base = Math.floor(position);
      let phase = Math.round((position - base) * PHASES);
      if (phase === PHASES) {
        phase = 0;
        base += 1;
      }
      const start = base - this.radius + 1;
      let sample = 0;
      for (let tap = 0; tap < width; tap += 1) {
        sample += data[start + tap] * this.kernel[phase * width + tap];
      }
      output.push(sample);
      position += this.step;
    }
    const keepFrom = Math.max(0, Math.floor(position) - this.radius);
    this.buffer = data.slice(keepFrom);
    this.position = position - keepFrom;
    return Float32Array.from(output);
  }

  /** 补零取出滤波器里剩余的尾音。 */
  flush(): Float32Array<ArrayBuffer> {
    return this.push(new Float32Array(this.radius + 1));
  }
}
