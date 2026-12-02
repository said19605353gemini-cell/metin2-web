export class AudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  private ensureCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        this.ctx = new Ctx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private tone(
    freq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    gainVal = 0.12
  ): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  playSlash(isCrit = false): void {
    if (isCrit) {
      this.tone(520, 140, 0.16, 'sawtooth', 0.14);
      setTimeout(() => this.tone(880, 320, 0.14, 'triangle', 0.1), 35);
    } else {
      this.tone(360, 110, 0.11, 'sawtooth', 0.09);
    }
  }

  playSkill(): void {
    this.tone(240, 620, 0.22, 'sawtooth', 0.12);
    setTimeout(() => this.tone(480, 180, 0.24, 'sine', 0.11), 60);
  }

  playHeal(): void {
    this.tone(440, 660, 0.18, 'sine', 0.1);
    setTimeout(() => this.tone(660, 880, 0.22, 'sine', 0.1), 90);
  }

  playPotion(): void {
    this.tone(540, 790, 0.14, 'sine', 0.09);
  }

  playPickup(): void {
    this.tone(820, 1180, 0.1, 'triangle', 0.08);
  }

  playMetinBreak(): void {
    this.tone(180, 55, 0.45, 'sawtooth', 0.18);
    setTimeout(() => this.tone(620, 240, 0.3, 'triangle', 0.12), 80);
  }

  playLevelUp(): void {
    const notes = [523, 659, 784, 1046];
    notes.forEach((n, idx) => {
      setTimeout(() => this.tone(n, n * 1.02, 0.22, 'triangle', 0.13), idx * 90);
    });
  }

  playUpgrade(success: boolean): void {
    if (success) {
      this.tone(587, 880, 0.2, 'triangle', 0.12);
      setTimeout(() => this.tone(880, 1174, 0.25, 'triangle', 0.12), 110);
    } else {
      this.tone(240, 95, 0.32, 'sawtooth', 0.13);
    }
  }
}
