/**
 * Real-Time Anime Pitch & Granular Overlap-Add Shifter AudioWorkletProcessor.
 * Used in Live Camera mode for zero-backend, low-latency anime voice changing.
 */
class AnimePitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "pitchRatio", defaultValue: 1.38, minValue: 0.6, maxValue: 2.2, automationRate: "k-rate" },
      { name: "mix", defaultValue: 1.0, minValue: 0.0, maxValue: 1.0, automationRate: "k-rate" },
    ];
  }

  constructor() {
    super();
    this.bufferSize = 8192;
    this.bufferMask = this.bufferSize - 1;
    this.ring = new Float32Array(this.bufferSize);
    this.writeIndex = 0;
    this.grainSize = 1536; // ~32ms window at 48kHz — low latency & smooth pitch
    this.phaseA = 0.0;
    this.phaseB = 0.5;
  }

  _readLinear(pos) {
    const wrapped = ((pos % this.bufferSize) + this.bufferSize) % this.bufferSize;
    const i0 = Math.floor(wrapped);
    const i1 = (i0 + 1) & this.bufferMask;
    const frac = wrapped - i0;
    return this.ring[i0] * (1 - frac) + this.ring[i1] * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) {
      return true;
    }

    const inCh = input[0];
    const outCh = output[0];
    const ratio = parameters.pitchRatio[0];
    const mix = parameters.mix[0];

    // Rate at which delay time drifts per sample
    const phaseStep = (1.0 - ratio) / this.grainSize;

    for (let i = 0; i < inCh.length; i++) {
      const x = inCh[i];
      this.ring[this.writeIndex] = x;

      if (Math.abs(ratio - 1.0) < 0.005 || mix < 0.01) {
        outCh[i] = x;
      } else {
        this.phaseA = (this.phaseA + phaseStep + 1.0) % 1.0;
        this.phaseB = (this.phaseA + 0.5) % 1.0;

        // Hann windows offset by 0.5 sum identically to 1.0
        const winA = 0.5 * (1.0 - Math.cos(2.0 * Math.PI * this.phaseA));
        const winB = 0.5 * (1.0 - Math.cos(2.0 * Math.PI * this.phaseB));

        const delayA = this.phaseA * this.grainSize + 32;
        const delayB = this.phaseB * this.grainSize + 32;

        const yA = this._readLinear(this.writeIndex - delayA);
        const yB = this._readLinear(this.writeIndex - delayB);
        const wet = yA * winA + yB * winB;

        outCh[i] = x * (1.0 - mix) + wet * mix;
      }

      this.writeIndex = (this.writeIndex + 1) & this.bufferMask;
    }

    // Mirror mono to stereo output if available
    if (output.length > 1 && output[1]) {
      output[1].set(outCh);
    }

    return true;
  }
}

registerProcessor("anime-pitch-processor", AnimePitchProcessor);
