// Bundled ComfyUI workflow templates (inlined so the extension doesn't
// need filesystem access). Mirrored from g:/本地部署/*.txt — keep in sync.
//
// Placeholders (%prompt%, %negative_prompt%, %width%, %height%, %steps%, %denoise%)
// are overwritten programmatically by ComfyUIBridge.generate.
//
// v0.8.0 大瘦身：删 pony / noobai / noobai_easyneg / noobai_miaomiao / majicmix /
//                wai_illustrious 6 个旧模型，只保留两个：
//                - asian_realism — 亚洲写实 PONY-XL（OL/职场/写实角色）
//                - wai_anihentai — waiANIHENTAIPONYXL_v60，PONY-XL 调教 anime hentai 模型
//                  替换 wai_illustrious 作为 anime 默认模型，无 ecchi 校服 prior、
//                  无气球胸畸形、NSFW 能力完整、cup 字母也不出 pasties。

// MOSS 这一类模型的文字编码器（Qwen3.5-9B）。模板里一律写大的那份；交给 ComfyUI 之前 lib/enc-pick.js 看设置和
// 电脑上有没有这个文件，该换小的就换（12-20 用户看了对比图定的：默认用 8 位 NSFW 版）。
//   大的：8 位 NSFW 版，载入 11.4 GB，每条提示词编 1.07 秒；小的：4 位官方版，载入 7 GB，每条 1.88 秒。
export const MOSS_ENC_BIG = 'qwen3.5_9b_ultra_heretic_int8_gptq.safetensors';
export const MOSS_ENC_SMALL = 'qwen3.5_9b_w4a8_gptq.safetensors';

export const workflowTemplates = {
    // waiANIHENTAIPONYXL v60 — PONY-XL 派生 anime hentai 模型。
    // v0.11.12 接入 DMD2 4step LoRA: 8 steps + lcm sampler + simple scheduler + CFG 1.6 + 0.7 strength
    // 速度: 30 步 → 8 步，约 4× 提速。质量: 接近原版，PONY-XL 系列 DMD2 兼容性最好。
    wai_anihentai: {
        "1": { "inputs": { "ckpt_name": "waiANIHENTAIPONYXL_v60.safetensors", "clip_skip": "2" }, "class_type": "CheckpointLoaderSimple" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["1", 1], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 4, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.45, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "WaiAniHentai_2K" }, "class_type": "SaveImage" }
    },

    // unholyDesireMixSinister v80 — anime hentai 模型（Illustrious 派生）。
    // 作者推荐: 16+ steps, CFG 2.5+, 8-10 steps + DPM++ 2M Karras + CFG 2.5 也可（速度快）。
    // 这里走标准 16 steps + DPM++ 2M Karras + CFG 2.5（速度+质量平衡）。
    // PREFIX: unholy-aesthetic + masterpiece 系。NEGATIVE: 作者推荐 anti-deformity 大段。
    // v0.11.12 unholy_desire 已经是自蒸馏 16 步配置，DMD2 叠加可能过度蒸馏。
    // **保持不接 DMD2**，维持原作者推荐 (dpmpp_2m karras CFG 2.5 16 步)。仍然快。
    unholy_desire: {
        "1": { "inputs": { "ckpt_name": "unholyDesireMixSinister_v80.safetensors", "clip_skip": "2" }, "class_type": "CheckpointLoaderSimple" },
        "6": { "inputs": { "model": ["1", 0], "object_to_patch": "diffusion_model", "residual_diff_threshold": 0.15, "start": 0.2, "end": 0.8, "max_consecutive_cache_hits": 5 }, "class_type": "ApplyFBCacheOnModel" },
        "7": { "inputs": { "clip": ["1", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["1", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["6", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 16, "cfg": 2.5, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["6", 0], "clip": ["1", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 8, "cfg": 2.5, "sampler_name": "dpmpp_2m", "scheduler": "karras", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.45, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "UnholyDesire_2K" }, "class_type": "SaveImage" }
    },

    // LUSTIFY! v8 Apex (lustifySDXLNSFW_apexV8) — 写实 NSFW 旗舰 (May 2026)
    // 作者明确警告：NOT Pony-based / NOT Illustrious-based —— 不要用 score_X / source_X tag。
    // 作者警告：shizoprompting (一堆加权暗示词堆叠) does more harm than good。
    // 双模式输入：同时支持 booru tag + 自然语言。
    // 作者推荐: DPM++ 2M SDE / 3M SDE + Exponential/Karras + 30 steps + CFG 2.5-4.5。
    // 原生 1536px 支持 (本工作流用 1024×1536 portrait, ESRGAN x2 后 = 2048×3072)。
    // 高视觉影响 tag (作者列举):
    //   - 摄影风格: analog photo / glamour photography / candid photo / amateur photo
    //   - 光照: cinematic lighting / soft lighting / dramatic lighting / warm golden hour lighting
    //   - 胶片: Ilford HP5 Plus / Fujicolor Pro / film grain
    //   - 摄影师: Alessio Albi / Martin Schoeller / Miles Aldridge / Tim Walker
    // v0.11.12 接入 DMD2 4step LoRA
    lustify_v8: {
        "1": { "inputs": { "ckpt_name": "lustifySDXLNSFW_apexV8.safetensors", "clip_skip": "2" }, "class_type": "CheckpointLoaderSimple" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["1", 1], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 1024, "height": 1536, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 4, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.4, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "Lustify_Apex_v8_3K" }, "class_type": "SaveImage" }
    },

    // Nova Asian XL Illustrious v5.0 (novaExanimeXL_ilV50) — v0.11.7 最终归 anime 组。
    // 实测：复杂 NSFW prompt 下 photo 路径色爆，作者 hires fix 模板需要 minimal prompt 才能稳。
    // 决定：作为亚洲脸特化的 Illustrious 动漫模型用，标准动漫工作流。
    // 保留 clip_skip="1" 削弱色偏；保留 FBCache 提速（本来主要色爆是 prompt 复杂度问题，FBCache 是次要）。
    // v0.11.12 接入 DMD2 4step LoRA
    nova_asian_il: {
        "1": { "inputs": { "ckpt_name": "novaExanimeXL_ilV50.safetensors", "clip_skip": "1" }, "class_type": "CheckpointLoaderSimple" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["1", 1], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 4, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.45, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "NovaAsian_IL_v5_2K" }, "class_type": "SaveImage" }
    },

    // Nova Orange XL Rex v1.0 (novaOrangeXL_rexV10) — Illustrious 派生 anime 模型 (v0.11.20)。
    // 作者推荐: euler_a + 20-30 steps + CFG 3-5；PREFIX 含 newest/very aesthetic/ultra-detailed；
    //   NEGATIVE 含 anti-old/cartoon/text/anti-conjoined + (worst quality, bad quality:1.2)。
    // v0.11.20 接入 DMD2 4step LoRA（与其他 5 个 IL/Pony 工作流一致）：
    //   8 steps + lcm + simple + CFG 1.6 + DMD2 weight 0.7。
    //   作者满血路径 (20-30 步 CFG 3-5) 若需要可手动切到 unholy_desire (16 步 CFG 2.5 无 DMD2)。
    // clip_skip="2"（IL 标准；不复用 nova_asian_il 的 clip_skip="1"，那个是为压制色偏的特殊配置）。
    nova_orange_xl: {
        "1": { "inputs": { "ckpt_name": "novaOrangeXL_rexV10.safetensors", "clip_skip": "2" }, "class_type": "CheckpointLoaderSimple" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["1", 1], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 4, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.45, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "NovaOrange_XL_2K" }, "class_type": "SaveImage" }
    },

    // illustAsianCoser v3 — 写实模型（替换 asian_realism 作为新写实默认）。
    // 作者推荐: dpmpp_sde + beta scheduler + 30 steps + ≥832x1216 + ADetailer。
    // 实测 5 角对比 asian_realism：身型审美完美命中"健身网红+腰细臀大腿粗腿长"，
    // 巨胸自然下垂无气球，0/10 出现赘肉。
    // 注意：模型训练集是 cosplay 棚拍，自带蓝/绿/紫胶片灯 prior，必须在 prompt 加 anti-color-tint
    // 暗示词把模型拉回自然光（在 prompt-builder 处理）。
    // v0.11.12 接入 DMD2 4step LoRA
    asian_realism: {
        "1": { "inputs": { "ckpt_name": "illustAsianCoser_v3.safetensors", "clip_skip": "2" }, "class_type": "CheckpointLoaderSimple" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["1", 1], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "30": { "inputs": { "model_name": "bbox/face_yolov8m.pt" }, "class_type": "UltralyticsDetectorProvider" },
        "31": { "inputs": { "image": ["11", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["1", 2], "guide_size": 512.0, "guide_size_for": true, "max_size": 1024.0, "seed": 12345, "steps": 4, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "positive": ["7", 0], "negative": ["8", 0], "denoise": 0.45, "feather": 5, "noise_mask": true, "force_inpaint": true, "bbox_threshold": 0.5, "bbox_dilation": 10, "bbox_crop_factor": 3.0, "sam_detection_hint": "center-1", "sam_dilation": 0, "sam_threshold": 0.93, "sam_bbox_expansion": 0, "sam_mask_hint_threshold": 0.7, "sam_mask_hint_use_negative": "False", "drop_size": 10, "bbox_detector": ["30", 0], "wildcard": "", "cycle": 1 }, "class_type": "FaceDetailer" },
        "27": { "inputs": { "model_name": "RealESRGAN_x2plus.pth" }, "class_type": "UpscaleModelLoader" },
        "28": { "inputs": { "upscale_model": ["27", 0], "image": ["31", 0] }, "class_type": "ImageUpscaleWithModel" },
        "12": { "inputs": { "images": ["28", 0], "filename_prefix": "IllustAsianCoser_2K" }, "class_type": "SaveImage" }
    },

    // ── v0.20.0 美漫风格的两个模型（12-17 用户自己挑的；一起下的 Comic Babes v2 是 SD1.5 老模型，不大听 tag，用户看了效果让删了）──
    // Atomico v7、Aristo Zenitt 是 Anima 底模：diffusion_models 里的单文件 + Anima 的小文字编码器（Qwen3 0.6B）+ Qwen-Image 的 VAE。
    // 文件名是下载后改的：atomico_v7_anima = 作者的 Tayhoo.safetensors，aristo_zenitt_anima = Zenite.safetensors。
    // 文字编码器用电脑上已有的 oneObsessionBranch_matureAnimaV1_txt_fp16（作者工作流里是 animaLLMLayerwiseFP8_v1，同一种，实测能带动）。
    // 采样器、CFG 照模型文件里自带的作者工作流（euler_ancestral + beta，CFG 4）；作者是 30 步、1024x1280，这里为了快用 12 步、832x1216（见 prompt-builder 的 SIZE）。
    // 读 danbooru tag。不接 DMD2、FaceDetailer、放大。
    atomico_anima: {
        "1": { "inputs": { "unet_name": "atomico_v7_anima.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": "oneObsessionBranch_matureAnimaV1_txt_fp16.safetensors", "type": "stable_diffusion", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "qwen_image_vae.safetensors" }, "class_type": "VAELoader" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["1", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 12, "cfg": 4.0, "sampler_name": "euler_ancestral", "scheduler": "beta", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "AtomicoV7" }, "class_type": "SaveImage" }
    },
    zenitt_anima: {
        "1": { "inputs": { "unet_name": "aristo_zenitt_anima.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": "oneObsessionBranch_matureAnimaV1_txt_fp16.safetensors", "type": "stable_diffusion", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "qwen_image_vae.safetensors" }, "class_type": "VAELoader" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["1", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 12, "cfg": 4.0, "sampler_name": "euler_ancestral", "scheduler": "beta", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "AristoZenitt" }, "class_type": "SaveImage" }
    },
    // ── v0.16.0 吃句子的真人模型（prompt 由 lib/scene-sentence.js 拼，不走 prompt-builder）──
    // 这三个都是 diffusion_models 里的单文件 + 单独的文字编码器 + FLUX.2 VAE，不接 DMD2、FaceDetailer、放大。
    // 节点号沿用 7=正向 8=反向 9=潜空间 10=采样 12=存图，comfyui-bridge 不用改。

    // Jade Moss v1.2 — MOSS-Image 架构（约 5B 单流 DiT，Qwen3.5-9B 文字编码器）的亚洲真人微调。
    // 作者推荐：prompt 以 "jadestyle，" 开头；er_sde + simple，25 步，CFG 3；跳层引导 single 26 —— 5080 上 86 秒一张。
    // 这里挂 lodestones 的 MOSS-Image-Base 8 步 DMD LoRA（GonzaLomo 里并的也是它）：CFG 1、euler，
    // 实测画质跟原配看不出差别。CFG 1 时反向词不起作用，也不用跳层引导。
    // 0.21.0 提速：1152x1536、8 步一张 18–21 秒，改成 896x1216、6 步约 10 秒（同一个种子比过，脸和衣服的细节看不出差别）。
    jade_moss: {
        "1": { "inputs": { "unet_name": "jade_moss_v1.2_int8_convrot.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "JadeMoss" }, "class_type": "SaveImage" }
    },

    // Asians JuggerNauts MOSS fp8 — Fineview Asians × Juggernaut 的融合（12-19 用户下的，对照后定成亚裔默认）。
    // 作者推荐 euler / er_sde、6–12 步、CFG 1；融合进去的一个模型已经带加速，所以不挂 8 步 DMD LoRA：
    //   挂了反而慢（这种 fp8 文件上打 LoRA，一张 20 秒），不挂 6 步 5.9 秒、8 步 7.3 秒（同样跑法 Jade 9.5 秒）。
    //   4 步脸偏软；er_sde 偏亮偏油；6 步和 8 步同种子比过，是同一张脸同一个构图，8 步皮肤纹理略实一点。
    // 脸比 Jade 好看，而且听"超模 / 网红 / 人妻"这类写法（Jade 不大听），所以它的开头句另写一套，见 scene-sentence.js 的 glam。
    // 身材比 Jade 画得紧实：丰满的人也带腰线和一点马甲线。
    asianjugg_moss: {
        "1": { "inputs": { "unet_name": "asian_juggernauts_moss_fp8.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["1", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "AsianJuggMoss" }, "class_type": "SaveImage" }
    },

    // GonzaLomo MOSS v12 DMD 12-19 深夜拿掉了（用户："质量太差了"）：一男一女的姿势一半以上人物错乱，
    // 改了提示词顺序（姿势放最前，见 scene-sentence.js 的 poseFirst）以后降到一成多，用户看了还是不要。
    // 模型文件也删了（用户说删）：用它画的老图不能再"去码"重画。

    // ── v0.21.0 又接进四个 MOSS-Image 底模的模型（12-17 夜用户自己下的）──
    // 跟 Jade 同一种架构、同一套加载法（单文件 + qwen3.5 文字编码器 + FLUX.2 VAE）。
    // 三个真人模型的作者给的都是慢配置（Moody Moss Mix 25 步 CFG 3.5；PaxSinica er_sde 30–40 步 CFG 3–4、写了"不要用加速 LoRA"；
    // Realistic Blend non-turbo 版 er_sde 24 步 CFG 3），这台机器上一张要 50 秒到一分半。用户要十秒上下一张，
    // 所以跟 Jade 一样挂 8 步 DMD LoRA、CFG 1：三个都照提示词画，露骨的照画。
    // 出图多快看文件的格式：fp8 的（Moody）每步约 0.8 秒；int8 的（PaxSinica、Realistic Blend、Jade）每步约 1.4 秒，
    // 这是 int8 这种压法本身算得慢，跟 LoRA 无关（不挂 LoRA 一样慢，载入时改成 fp8 也没用）。所以 int8 的三个用小一号的画幅、6 步。
    moody_moss: {
        "1": { "inputs": { "unet_name": "moody_moss_mix_v7.2_fp8.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 1024, "height": 1344, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "MoodyMoss" }, "class_type": "SaveImage" }
    },
    paxsinica_moss: {
        "1": { "inputs": { "unet_name": "moss_paxsinica_v3_int8_convrot.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "PaxSinicaMoss" }, "class_type": "SaveImage" }
    },
    realblend_moss: {
        "1": { "inputs": { "unet_name": "realistic_blend_moss_v1_nonturbo.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "RealBlendMoss" }, "class_type": "SaveImage" }
    },

    // clmdxgq MOSS 动漫 1.0 — MOSS-Image 底模的动漫模型，放在动漫那份列表里，提示词走"写句子"那条路
    // （句子开头写的是照片，它照样画成动漫；开头改成 "Anime illustration of" 反而整张不听提示词，试过）。
    // 起雾的根子（12-18 查清）：文件是 fp16 的（9.5 GB），以前为省显存按 fp8 载入（weight_dtype: fp8_e4m3fn），
    //   这种直接砍精度的载法把这个模型的颜色和对比度压淡了，整张发灰；再挂加速 LoRA 就成了一层重雾
    //   （用户："朦胧感的滤镜很重"），所以当时没敢挂 LoRA，只能 8 步 CFG 3.5 慢慢画，一张 18–20 秒。
    //   同一条提示词同一个种子，只把载入精度改回 default，颜色、对比度、线条就跟作者的示例图一个样了；
    //   步数加到 30、换成作者的质量词和触发词（clmdxgq, @clmdxgq）都去不掉那层雾，只有载入精度管用。别再改回 fp8
    //   （按 fp8 载入也不快：挂着 LoRA 时两种载法搬进显存都是 4 秒上下）。
    // 现在的跑法（用户："朦胧感是次要的，缩短时间是主要的"）：原精度载入 + 8 步 DMD LoRA、CFG 1、6 步（12-19 用户看了 4 / 6 / 8 步的同种子对照后定：6 步线条比 4 步干净，每张多 1.4 秒上下；先编后画以后一张 5.5 → 7 秒）。
    //   原来 8 步每步算两遍模型共 16 遍，现在 4 遍。4、5、6 步同种子比过，4 步的线条和蕾丝都还清楚。
    //   挂 LoRA 以后画面比不挂的亮一些、白一些，偶尔衣服颜色不照提示词（米色睡裙画成白蕾丝，换个种子又对了）。
    //   想要跟作者示例图一样的颜色、不在乎多几秒：去掉节点 4 的 LoRA，改成 CFGOverride
    //   （{ model: ["1",0], cfg: 1.0, start_percent: 0.3125, end_percent: 1.0 }）、8 步 CFG 3.5、反向词打开——
    //   头三步用 CFG、后五步 CFG 1 不算反向词，共算 11 遍，画面跟全程 CFG 3.5 看不出差别。
    // 剩下的时间大半不在画上：每张图都要把文字编码器（7 GB）和画图模型（9.7 GB）轮流搬进显存，16 GB 放不下两个。
    clmd_anime_moss: {
        "1": { "inputs": { "unet_name": "clmdxgq_moss_anime_v1_fp16.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "ClmdAnimeMoss" }, "class_type": "SaveImage" }
    },

    // ── 12-19 晚 欧美裔真人又接两个（用户下了三个来比，Illustrious Realism v4 没接：挂加速以后画面发暗、不听发色，不挂加速要 25 步还常冒色块）──
    // Lox's Absolute Realism V2.8 — Illustrious 系的真人模型（SDXL 整合包，自带 VAE），读 tag。
    // 作者推荐 DPM++ 2M SDE / Karras / 25 步 / CFG 5–7、1024×1536，这台机器一张 6–9 秒；
    // 挂 DMD2（0.7）、lcm 8 步、CFG 1.6、832×1216 一张 1.8 秒，同种子比过：脸和质感差不多，反倒更稳——
    // 作者那档（CFG 5 以上）隔几张就冒出不相干的色块（红心、蓝手套、裸体上的红色块），挂加速的没有。
    // 不接脸部精修、不放大：这个画幅脸已经清楚，加精修一张多 1.5 秒，看不出差别。
    // 提示词的写法跟老的读 tag 的真人模型不一样（短反向词、去权重、颜色加权、身材 tag），见 scene-compose.js 的 PLAIN_TAG_MODELS。
    // 节点 4 = CLIP 取倒数第二层（Illustrious 系的惯例，测试时就是这么跑的）；节点 5 = DMD2，位置跟别的 SDXL 工作流一样。
    lox_realism_xl: {
        "1": { "inputs": { "ckpt_name": "loxAbsoluteRealism_v28.safetensors" }, "class_type": "CheckpointLoaderSimple" },
        "4": { "inputs": { "clip": ["1", 1], "stop_at_clip_layer": -2 }, "class_type": "CLIPSetLastLayer" },
        "5": { "inputs": { "model": ["1", 0], "clip": ["4", 0], "lora_name": "dmd2_sdxl_4step_lora_fp16.safetensors", "strength_model": 0.7, "strength_clip": 0.7 }, "class_type": "LoraLoader" },
        "7": { "inputs": { "clip": ["5", 1], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["5", 1], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 832, "height": 1216, "batch_size": 1 }, "class_type": "EmptyLatentImage" },
        "10": { "inputs": { "model": ["5", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 8, "cfg": 1.6, "sampler_name": "lcm", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["1", 2] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "AbsoluteRealism" }, "class_type": "SaveImage" }
    },
    // RETINA NCT MOSS — MOSS-Image 架构（int8），读句子。作者：26 步 CFG 2.8 euler / sgm_uniform、"不用加速 LoRA"，这台机器一张 53 秒；
    // 跟 Jade、PaxSinica 一样挂 8 步加速 LoRA、CFG 1、6 步，画出来跟作者那档几乎是同一张，一张 9 秒。
    retina_moss: {
        "1": { "inputs": { "unet_name": "retina_nct_moss_int8_convrot.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "RetinaMoss" }, "class_type": "SaveImage" }
    },

    // Dirty Moss V3 — MOSS-Image 架构（int8），读句子，底子是手机随手拍的素人照片。作者：25 步 CFG 2.5 er_sde / simple、1152×1440，
    // 这台机器一张 69 秒（小画幅）；挂 8 步加速 LoRA、CFG 1、6 步，构图和人几乎一样，一张 6.4 秒。8 步、er_sde、LoRA 0.8 都看不出差别。
    dirty_moss: {
        "1": { "inputs": { "unet_name": "dirty_moss_v3_int8_convrot.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "4": { "inputs": { "model": ["1", 0], "lora_name": "moss_image_base_8steps_dmd_lora.safetensors", "strength_model": 1.0 }, "class_type": "LoraLoaderModelOnly" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["4", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "DirtyMoss" }, "class_type": "SaveImage" }
    },
    // Realism by Stable Yogi V2.5 Extended — MOSS-Image 架构（int8），读句子。作者：10 步 CFG 1.5 er_sde / beta、1024×1536（这台机器一张 30 秒上下）。
    // 模型自己就是少步数的，不挂加速 LoRA（挂了画面发白、衣服丢）；CFG 1、euler / simple 6 步跟作者那档看不出差别，一张 7.4 秒。
    yogi_moss: {
        "1": { "inputs": { "unet_name": "stableyogi_realism_moss_v25_int8_convrot.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": MOSS_ENC_BIG, "type": "moss_image", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["1", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 6, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "StableYogi" }, "class_type": "SaveImage" }
    },
    // LUST — FLUX.2 Klein 9B（base，没蒸馏）的真人微调，文字编码器是 Qwen3-8B。
    // 作者推荐：Euler + simple/beta，16–30 步，CFG 3.5–8，896×1216 / 1024×1344。
    lust_klein: {
        "1": { "inputs": { "unet_name": "lust_klein9b_fp8.safetensors", "weight_dtype": "default" }, "class_type": "UNETLoader" },
        "2": { "inputs": { "clip_name": "qwen_3_8b_fp8mixed.safetensors", "type": "flux2", "device": "default" }, "class_type": "CLIPLoader" },
        "3": { "inputs": { "vae_name": "flux2-vae.safetensors" }, "class_type": "VAELoader" },
        "7": { "inputs": { "clip": ["2", 0], "text": "%prompt%" }, "class_type": "CLIPTextEncode" },
        "8": { "inputs": { "clip": ["2", 0], "text": "%negative_prompt%" }, "class_type": "CLIPTextEncode" },
        "9": { "inputs": { "width": 896, "height": 1216, "batch_size": 1 }, "class_type": "EmptyFlux2LatentImage" },
        "10": { "inputs": { "model": ["1", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0], "seed": 0, "steps": 20, "cfg": 4.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0 }, "class_type": "KSampler" },
        "11": { "inputs": { "samples": ["10", 0], "vae": ["3", 0] }, "class_type": "VAEDecode" },
        "12": { "inputs": { "images": ["11", 0], "filename_prefix": "LustKlein" }, "class_type": "SaveImage" }
    },
};
