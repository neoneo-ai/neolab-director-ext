/**
 * AnimationPlayer - Three.js 动画播放器
 * 播放 3dpose.animation/1 格式的动画文件
 * 
 * 用法:
 *   import { AnimationPlayer } from './animation/AnimationPlayer.js';
 *   const player = new AnimationPlayer({ container, camera, characterKey: 'ybot' });
 *   await player.loadCharacter();
 *   await player.loadAnimation('animation.json');
 *   player.play();
 */
import * as THREE from 'three';
import { loadCharacter } from '../core/character.js';
import { PoseController } from '../pose/poseController.js';

export class AnimationPlayer {
    /**
     * @param {Object} options
     * @param {HTMLElement} options.container - 容器元素
     * @param {THREE.Camera} options.camera - Three.js 相机
     * @param {string} [options.characterKey='ybot'] - 角色 key
     * @param {THREE.Scene} [options.scene] - 可选，外部场景
     * @param {THREE.WebGLRenderer} [options.renderer] - 可选，外部渲染器
     */
    constructor({ container, camera, characterKey = 'ybot', scene, renderer } = {}) {
        if (!container) throw new Error('container 是必需的');
        if (!camera) throw new Error('camera 是必需的');

        this.container = container;
        this.camera = camera;
        this.characterKey = characterKey;

        // Three.js 核心
        this.scene = scene || new THREE.Scene();
        this.renderer = renderer || new THREE.WebGLRenderer({ antialias: true, alpha: true });
        this.renderer.setSize(container.clientWidth, container.clientHeight);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        if (!renderer) container.appendChild(this.renderer.domElement);

        // 状态
        this.character = null;
        this.poseCtrl = null;
        this.animationData = null;
        this.currentFrame = 0;
        this.isPlaying = false;
        this.playbackSpeed = 1.0;
        this.lastTime = 0;
        this.frameInterval = 1 / 30; // 默认 30fps
        this.onFrameChange = null; // 回调: (frameIndex, frameData) => void
        this.onComplete = null; // 回调: () => void

        // 灯光
        this.setupLights();

        // 监听容器大小变化
        this.resizeObserver = new ResizeObserver(() => this.onResize());
        this.resizeObserver.observe(container);
    }

    setupLights() {
        const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.2);
        hemi.position.set(0, 5, 0);
        this.scene.add(hemi);

        const dir = new THREE.DirectionalLight(0xffffff, 0.8);
        dir.position.set(3, 5, 4);
        dir.castShadow = true;
        this.scene.add(dir);
    }

    /**
     * 加载角色
     * @returns {Promise<Object>} character 对象
     */
    async loadCharacter() {
        this.character = await loadCharacter(this.characterKey);
        this.scene.add(this.character.root);

        this.poseCtrl = new PoseController(this.character.hips, {
            domElement: this.renderer.domElement,
            camera: this.camera,
        });

        console.log(`✅ 角色加载完成: ${this.characterKey} (${this.character.boneCount} 骨骼)`);
        return this.character;
    }

    /**
     * 从 URL 加载动画文件
     * @param {string} jsonPath - 动画 JSON 文件路径
     * @returns {Promise<Object>} animationData
     */
    async loadAnimation(jsonPath) {
        const response = await fetch(jsonPath);
        if (!response.ok) throw new Error(`加载失败: ${response.status}`);
        this.animationData = await response.json();
        return this._initAnimation();
    }

    /**
     * 直接加载动画数据对象
     * @param {Object} data - 动画数据
     * @returns {Object} animationData
     */
    loadAnimationData(data) {
        this.animationData = data;
        return this._initAnimation();
    }

    _initAnimation() {
        if (!this.animationData) throw new Error('无动画数据');
        if (this.animationData.format !== '3dpose.animation/1') {
            throw new Error(`不支持的动画格式: ${this.animationData.format}`);
        }

        this.frameInterval = 1 / (this.animationData.meta?.processedFps || 30);
        this.currentFrame = 0;
        this.isPlaying = false;

        console.log(`🎬 动画加载: ${this.animationData.meta?.frameCount || 0} 帧, ${this.animationData.meta?.duration?.toFixed(2) || 0}s`);
        return this.animationData;
    }

    /** 开始播放 */
    play() {
        if (!this.animationData) return;
        this.isPlaying = true;
        this.lastTime = performance.now();
        this._animate();
    }

    /** 暂停播放 */
    pause() {
        this.isPlaying = false;
    }

    /** 停止并回到第一帧 */
    stop() {
        this.isPlaying = false;
        this.currentFrame = 0;
        this.applyFrame(0);
        this.render();
    }

    /** 设置播放速度 */
    setSpeed(speed) {
        this.playbackSpeed = Math.max(0.01, Math.min(5, speed));
    }

    /** 跳转到指定帧 */
    seek(frame) {
        if (!this.animationData) return;
        this.currentFrame = Math.max(0, Math.min(frame, this.animationData.frames.length - 1));
        this.applyFrame(this.currentFrame);
        this.render();
    }

    /** 跳转到指定时间（秒） */
    seekTime(time) {
        if (!this.animationData) return;
        const frame = Math.round(time / this.frameInterval);
        this.seek(frame);
    }

    /** 获取当前播放进度 (0-1) */
    getProgress() {
        if (!this.animationData || !this.animationData.frames.length) return 0;
        return this.currentFrame / (this.animationData.frames.length - 1);
    }

    /** 获取当前时间（秒） */
    getCurrentTime() {
        return this.currentFrame * this.frameInterval;
    }

    /** 获取总时长（秒） */
    getDuration() {
        return this.animationData?.meta?.duration || 0;
    }

    /** 核心动画循环 */
    _animate() {
        if (!this.isPlaying) return;

        const now = performance.now();
        const delta = (now - this.lastTime) / 1000 * this.playbackSpeed;
        this.lastTime = now;

        // 计算应该播放的帧
        const frameAdvance = delta / this.frameInterval;
        this.currentFrame += frameAdvance;

        const totalFrames = this.animationData.frames.length;
        if (this.currentFrame >= totalFrames) {
            this.currentFrame = 0; // 循环播放
            if (this.onComplete) this.onComplete();
        }

        const frameIndex = Math.floor(this.currentFrame);
        this.applyFrame(frameIndex);
        this.render();

        if (this.onFrameChange) {
            this.onFrameChange(frameIndex, this.animationData.frames[frameIndex]);
        }

        requestAnimationFrame(() => this._animate());
    }

    /** 应用单帧姿态（帧里存的是场景文件的 rig 主体） */
    applyFrame(frameIndex) {
        if (!this.animationData || frameIndex >= this.animationData.frames.length) return;

        const frameData = this.animationData.frames[frameIndex];
        const subject = frameData.pose;

        const result = this.poseCtrl.applySubject(subject, {
            view: null,
            applyView: false,
            applyRoot: true,
            ground: false, // 已经在重定向时处理了
            undo: false,
            strict: false,
        });

        if (!result.ok) {
            console.warn(`帧 ${frameIndex} 应用失败:`, result.errors);
        }

        this.character.hips.updateMatrixWorld(true);
    }

    /** 渲染一帧 */
    render() {
        this.renderer.render(this.scene, this.camera);
    }

    /** 容器大小变化 */
    onResize() {
        const { clientWidth, clientHeight } = this.container;
        this.renderer.setSize(clientWidth, clientHeight);
        this.camera.aspect = clientWidth / clientHeight;
        this.camera.updateProjectionMatrix();
    }

    /** 释放资源 */
    dispose() {
        this.isPlaying = false;
        this.resizeObserver.disconnect();
        if (this.renderer.domElement.parentNode === this.container) {
            this.container.removeChild(this.renderer.domElement);
        }
        this.renderer.dispose();
        if (this.character) {
            this.character.root.traverse(obj => {
                if (obj.geometry) obj.geometry.dispose();
                if (obj.material) {
                    if (Array.isArray(obj.material)) {
                        obj.material.forEach(m => m.dispose());
                    } else {
                        obj.material.dispose();
                    }
                }
            });
        }
    }
}

/**
 * 创建默认播放器的便捷函数
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @returns {Promise<AnimationPlayer>}
 */
export async function createPlayer(container, options = {}) {
    const { characterKey = 'ybot', camera } = options;
    const cam = camera || new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 100);
    cam.position.set(1.5, 1.3, 2.5);

    const player = new AnimationPlayer({ container, camera: cam, characterKey });
    await player.loadCharacter();
    return player;
}

export default AnimationPlayer;