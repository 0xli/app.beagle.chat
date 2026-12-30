#ifndef BEAGLE_WMA_H
#define BEAGLE_WMA_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
#if defined(__GNUC__)
#define BEAGLE_API __attribute__((visibility("default")))
#else
#define BEAGLE_API
#endif
typedef struct { double seconds; int sample_rate; int channels; char codec[32]; } beagle_wma_info;
enum { BEAGLE_WMA_OK=0, BEAGLE_WMA_NOT_WMA=-1, BEAGLE_WMA_DRM=-2, BEAGLE_WMA_UNSUPPORTED=-3, BEAGLE_WMA_DAMAGED=-4, BEAGLE_WMA_NO_SPACE=-5, BEAGLE_WMA_CANCELLED=-6, BEAGLE_WMA_TOO_LONG=-7 };
BEAGLE_API int beagle_wma_probe(const char *in, beagle_wma_info *info);
BEAGLE_API int beagle_wma_to_wav(const char *in, const char *out, int64_t max_out_bytes, volatile int *cancel, beagle_wma_info *info);
BEAGLE_API int beagle_wma_memory(const uint8_t *in, size_t in_size, uint8_t **out, size_t *out_size, int64_t max_out_bytes, volatile int *cancel, beagle_wma_info *info);
BEAGLE_API void beagle_wma_free(void *p);
#ifdef __cplusplus
}
#endif
#endif
