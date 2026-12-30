#include "beagle_wma.h"
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libswresample/swresample.h>
#include <libavutil/channel_layout.h>
#include <libavutil/mem.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>

typedef struct { const uint8_t *p; size_t n, pos; volatile int *cancel; FILE *file; size_t read_limit; } Input;
static int rd(void *o,uint8_t *b,int n) { Input *i=o; if(i->cancel && __atomic_load_n(i->cancel,__ATOMIC_RELAXED)) return AVERROR_EXIT; size_t end=i->read_limit && i->read_limit<i->n?i->read_limit:i->n; if(i->pos>=end) return AVERROR_EOF; if((size_t)n>end-i->pos)n=(int)(end-i->pos); if(i->file){size_t got=fread(b,1,n,i->file); if(!got)return ferror(i->file)?AVERROR(EIO):AVERROR_EOF; n=(int)got;} else memcpy(b,i->p+i->pos,n); i->pos+=n; return n; }
static int64_t seekin(void *o,int64_t off,int whence) { Input *i=o; if(whence==AVSEEK_SIZE)return i->n; whence &= ~AVSEEK_FORCE; int64_t base=whence==SEEK_SET?0:whence==SEEK_CUR?(int64_t)i->pos:whence==SEEK_END?(int64_t)i->n:-1; if(base<0 || off < -base || off > (int64_t)i->n-base)return AVERROR(EINVAL); size_t pos=(size_t)(base+off); if(i->file && fseeko(i->file,(off_t)pos,SEEK_SET))return AVERROR(EIO); i->pos=pos; return (int64_t)pos; }
static int interrupted(void *o) { Input *i=o; return i->cancel && __atomic_load_n(i->cancel,__ATOMIC_RELAXED); }
static void put16(uint8_t *p,unsigned v){p[0]=v;p[1]=v>>8;}
static void put32(uint8_t *p,uint32_t v){put16(p,v);put16(p+2,v>>16);}
static int drm_header(const uint8_t *p,size_t n) {
 static const uint8_t a[16]={0x22,0x11,0xb3,0xfb,0xbd,0x23,0x11,0xd2,0xb4,0xb7,0x00,0xa0,0xc9,0x55,0xfc,0x6e};
 static const uint8_t b[16]={0x29,0x8a,0xe6,0x14,0x26,0x22,0x4c,0x17,0xb9,0x35,0xda,0xe0,0x7e,0xe9,0x28,0x9c};
 size_t pos=30; while(pos<=n && n-pos>=24) { uint64_t len=0; for(int k=7;k>=0;k--)len=(len<<8)|p[pos+16+k]; if(len<24||len>n-pos)break; if(!memcmp(p+pos,a,16)||!memcmp(p+pos,b,16))return 1; pos+=(size_t)len; } return 0;
}
static int truncated_asf(const uint8_t *p,size_t n,size_t actual) {
 static const uint8_t guid[16]={0xa1,0xdc,0xab,0x8c,0x47,0xa9,0xcf,0x11,0x8e,0xe4,0x00,0xc0,0x0c,0x20,0x53,0x65};
 size_t pos=30; while(pos<=n && n-pos>=24){uint64_t len=0;for(int k=7;k>=0;k--)len=(len<<8)|p[pos+16+k];if(len<24||len>n-pos)break;if(!memcmp(p+pos,guid,16)&&len>=92){uint64_t file=0;for(int k=7;k>=0;k--)file=(file<<8)|p[pos+40+k];unsigned flags=p[pos+88];if(!(flags&1)&&file>actual)return 1;}pos+=(size_t)len;}return 0;
}
static int supported(enum AVCodecID id){return id==AV_CODEC_ID_WMAV1||id==AV_CODEC_ID_WMAV2||id==AV_CODEC_ID_WMAPRO||id==AV_CODEC_ID_WMALOSSLESS||id==AV_CODEC_ID_WMAVOICE;}
void beagle_wma_free(void *p){free(p);}
static int decode(Input input,const uint8_t *data,size_t header_size,uint8_t **out,size_t *out_size,FILE *sink,int64_t max,beagle_wma_info *info,int probe){
 size_t size=input.n; volatile int *cancel=input.cancel;
 int ret=BEAGLE_WMA_DAMAGED, stream=-1, r, eof=0; unsigned packets_without_output=0; AVFormatContext *fmt=NULL; AVIOContext *io=NULL; AVCodecContext *dec=NULL; SwrContext *swr=NULL; AVPacket *pkt=NULL; AVFrame *frame=NULL; uint8_t *buf=NULL; size_t used=44, cap=44;
 static const uint8_t asf[16]={0x30,0x26,0xb2,0x75,0x8e,0x66,0xcf,0x11,0xa6,0xd9,0x00,0xaa,0x00,0x62,0xce,0x6c};
 if(out)*out=NULL; if(out_size)*out_size=0; if(info)memset(info,0,sizeof(*info)); if(!data||size<16||header_size<16||memcmp(data,asf,16))return BEAGLE_WMA_NOT_WMA; if(drm_header(data,header_size))return BEAGLE_WMA_DRM; if(!input.file && truncated_asf(data,size,size))return BEAGLE_WMA_DAMAGED; if(max<44)return BEAGLE_WMA_TOO_LONG; if(cancel&&__atomic_load_n(cancel,__ATOMIC_RELAXED))return BEAGLE_WMA_CANCELLED;
 fmt=avformat_alloc_context(); if(!fmt){ret=BEAGLE_WMA_NO_SPACE;goto done;} io=avio_alloc_context(av_malloc(32768),32768,0,&input,rd,NULL,seekin); if(!io){ret=BEAGLE_WMA_NO_SPACE;goto done;} fmt->pb=io; fmt->flags|=AVFMT_FLAG_CUSTOM_IO; fmt->interrupt_callback.callback=interrupted; fmt->interrupt_callback.opaque=&input;
 if(avformat_open_input(&fmt,NULL,av_find_input_format("asf"),NULL)<0)goto done; if(!probe && avformat_find_stream_info(fmt,NULL)<0)goto done;
 for(unsigned j=0;j<fmt->nb_streams;j++){ AVCodecParameters *p=fmt->streams[j]->codecpar; if(p->codec_type==AVMEDIA_TYPE_AUDIO){stream=j; if(supported(p->codec_id))break;} }
 if(stream<0){ret=BEAGLE_WMA_UNSUPPORTED;goto done;} AVStream *st=fmt->streams[stream]; if(!supported(st->codecpar->codec_id)){ret=BEAGLE_WMA_UNSUPPORTED;goto done;}
 if(av_dict_get(fmt->metadata,"encryption",NULL,0) || av_dict_get(st->metadata,"encryption",NULL,0)){ret=BEAGLE_WMA_DRM;goto done;}
 if(probe){ int ch=st->codecpar->ch_layout.nb_channels, rate=st->codecpar->sample_rate; if(ch<1||ch>32||rate<1||rate>384000)goto done; double seconds=st->duration>0 && st->duration!=AV_NOPTS_VALUE ? st->duration*av_q2d(st->time_base) : (fmt->duration>0 && fmt->duration!=AV_NOPTS_VALUE ? (double)fmt->duration/AV_TIME_BASE : 0); if(seconds>3*3600){ret=BEAGLE_WMA_TOO_LONG;goto done;} if(info){info->sample_rate=rate;info->channels=ch;info->seconds=seconds;snprintf(info->codec,sizeof(info->codec),"%s",avcodec_get_name(st->codecpar->codec_id));} ret=0;goto done;}
 const AVCodec *codec=avcodec_find_decoder(st->codecpar->codec_id); if(!codec){ret=BEAGLE_WMA_UNSUPPORTED;goto done;} dec=avcodec_alloc_context3(codec); if(!dec){ret=BEAGLE_WMA_NO_SPACE;goto done;} if(avcodec_parameters_to_context(dec,st->codecpar)<0||avcodec_open2(dec,codec,NULL)<0)goto done;
 int channels=dec->ch_layout.nb_channels, rate=dec->sample_rate; if(channels<1||channels>32||rate<1||rate>384000)goto done;
 if(fmt->duration > 3LL * 3600 * AV_TIME_BASE){ret=BEAGLE_WMA_TOO_LONG;goto done;}
 if(fmt->duration>0 && (long double)fmt->duration/AV_TIME_BASE*rate*channels*2+44>max){ret=BEAGLE_WMA_TOO_LONG;goto done;}
 if(swr_alloc_set_opts2(&swr,&dec->ch_layout,AV_SAMPLE_FMT_S16,rate,&dec->ch_layout,dec->sample_fmt,rate,0,NULL)<0||swr_init(swr)<0)goto done;
 buf=malloc(cap); if(sink){uint8_t zero[44]={0};if(fwrite(zero,1,44,sink)!=44){ret=BEAGLE_WMA_NO_SPACE;goto done;}} pkt=av_packet_alloc(); frame=av_frame_alloc(); if(!buf||!pkt||!frame){ret=BEAGLE_WMA_NO_SPACE;goto done;}
 while(!eof){ if(interrupted(&input)){ret=BEAGLE_WMA_CANCELLED;goto done;} if (++packets_without_output > 4096) goto done; r=av_read_frame(fmt,pkt); if(r<0){if(r!=AVERROR_EOF)goto done; eof=1; r=avcodec_send_packet(dec,NULL);} else {if(pkt->stream_index!=stream){av_packet_unref(pkt);continue;} r=avcodec_send_packet(dec,pkt); av_packet_unref(pkt);} if(r<0&&r!=AVERROR_EOF)goto done;
 while((r=avcodec_receive_frame(dec,frame))>=0){ packets_without_output=0; int count=swr_get_out_samples(swr,frame->nb_samples); if(count<0 || (uint64_t)count*channels*2 > (uint64_t)max-used || (uint64_t)count*channels*2 > UINT32_MAX-36-used){ret=BEAGLE_WMA_TOO_LONG;goto done;} if ((uint64_t)(used-44)+(uint64_t)count*channels*2 > (uint64_t)3*3600*rate*channels*2){ret=BEAGLE_WMA_TOO_LONG;goto done;} size_t bytes=(size_t)count*channels*2; size_t need=sink?bytes:used+bytes; if(need>cap){size_t next=cap; while(next<need){if(next>SIZE_MAX/2){next=need;break;}next*=2;} uint8_t *p=realloc(buf,next);if(!p){ret=BEAGLE_WMA_NO_SPACE;goto done;}buf=p;cap=next;} uint8_t *dst=buf+(sink?0:used); int got=swr_convert(swr,&dst,count,(const uint8_t **)frame->extended_data,frame->nb_samples); if(got<0)goto done; size_t written=(size_t)got*channels*2; if(sink && fwrite(buf,1,written,sink)!=written){ret=BEAGLE_WMA_NO_SPACE;goto done;} used+=written; av_frame_unref(frame); } if(r!=AVERROR(EAGAIN)&&r!=AVERROR_EOF)goto done;
 }
 if(used==44)goto done; if(sink && cap<44){uint8_t *p=realloc(buf,44);if(!p){ret=BEAGLE_WMA_NO_SPACE;goto done;}buf=p;cap=44;} memcpy(buf,"RIFF",4);put32(buf+4,(uint32_t)used-8);memcpy(buf+8,"WAVEfmt ",8);put32(buf+16,16);put16(buf+20,1);put16(buf+22,channels);put32(buf+24,rate);put32(buf+28,rate*channels*2);put16(buf+32,channels*2);put16(buf+34,16);memcpy(buf+36,"data",4);put32(buf+40,(uint32_t)used-44);
 if(info){info->sample_rate=rate;info->channels=channels;info->seconds=(double)(used-44)/(rate*channels*2);snprintf(info->codec,sizeof(info->codec),"%s",codec->name);} if(sink){if(fseeko(sink,0,SEEK_SET)||fwrite(buf,1,44,sink)!=44){ret=BEAGLE_WMA_NO_SPACE;goto done;}}else {*out=buf;*out_size=used;buf=NULL;}ret=0;
 done: if(interrupted(&input))ret=BEAGLE_WMA_CANCELLED; free(buf);av_frame_free(&frame);av_packet_free(&pkt);swr_free(&swr);avcodec_free_context(&dec);avformat_close_input(&fmt);if(io){av_freep(&io->buffer);avio_context_free(&io);}return ret;
}
int beagle_wma_memory(const uint8_t *data,size_t size,uint8_t **out,size_t *out_size,int64_t max,volatile int *cancel,beagle_wma_info *info){
 if(out)*out=NULL; if(out_size)*out_size=0; if(info)memset(info,0,sizeof(*info));
 if(!out || !out_size || !data)return BEAGLE_WMA_NOT_WMA;
 if(size>64u*1024u*1024u)return BEAGLE_WMA_TOO_LONG;
 Input input={data,size,0,cancel,NULL}; return decode(input,data,size,out,out_size,NULL,max,info,0);
}
static int open_input(const char *path, FILE **fp, size_t *size, uint8_t prefix[30]) {
 static const uint8_t asf[16]={0x30,0x26,0xb2,0x75,0x8e,0x66,0xcf,0x11,0xa6,0xd9,0x00,0xaa,0x00,0x62,0xce,0x6c};
 FILE *f; off_t n; uint64_t h=0; uint8_t object[92];
 if(!path || !(f=fopen(path,"rb")))return BEAGLE_WMA_DAMAGED;
 if(fseeko(f,0,SEEK_END)||(n=ftello(f))<0||(uint64_t)n>SIZE_MAX||fseeko(f,0,SEEK_SET)){fclose(f);return BEAGLE_WMA_DAMAGED;}
 if(n<16){fclose(f);return BEAGLE_WMA_NOT_WMA;}
 if(fread(prefix,1,n<30?(size_t)n:30,f)!=(n<30?(size_t)n:30)){fclose(f);return BEAGLE_WMA_DAMAGED;}
 if(memcmp(prefix,asf,16)){fclose(f);return BEAGLE_WMA_NOT_WMA;}
 if(n<30){fclose(f);return BEAGLE_WMA_DAMAGED;}
 for(int k=7;k>=0;k--)h=(h<<8)|prefix[16+k];
 if(h<30||h>(uint64_t)n){fclose(f);return BEAGLE_WMA_DAMAGED;}
 uint64_t pos=30;
 while(pos<h){
  if(h-pos<24||fseeko(f,(off_t)pos,SEEK_SET)||fread(object,1,24,f)!=24){fclose(f);return BEAGLE_WMA_DAMAGED;}
  uint64_t len=0;for(int k=7;k>=0;k--)len=(len<<8)|object[16+k];
  if(len<24||len>h-pos){fclose(f);return BEAGLE_WMA_DAMAGED;}
  uint8_t check[122]={0};memcpy(check+30,object,24);
  if(!memcmp(object,"\x22\x11\xb3\xfb\xbd\x23\x11\xd2\xb4\xb7\x00\xa0\xc9\x55\xfc\x6e",16)||!memcmp(object,"\x29\x8a\xe6\x14\x26\x22\x4c\x17\xb9\x35\xda\xe0\x7e\xe9\x28\x9c",16)){fclose(f);return BEAGLE_WMA_DRM;}
  if(len>=92){if(fread(check+54,1,68,f)!=68){fclose(f);return BEAGLE_WMA_DAMAGED;}check[46]=92;memset(check+47,0,7);if(truncated_asf(check,122,(size_t)n)){fclose(f);return BEAGLE_WMA_DAMAGED;}}
  pos+=len;
 }
 rewind(f); *fp=f;*size=(size_t)n;return 0;
}
int beagle_wma_probe(const char *in,beagle_wma_info *info){
 if(info)memset(info,0,sizeof(*info)); FILE *f;size_t n;uint8_t prefix[30];int r=open_input(in,&f,&n,prefix);if(r)return r;
 uint64_t h=0;for(int k=7;k>=0;k--)h=(h<<8)|prefix[16+k];
 Input input={NULL,n,0,NULL,f,h>(uint64_t)n-((n>=50)?50:n)?n:(size_t)h+50};r=decode(input,prefix,30,NULL,NULL,NULL,INT64_MAX,info,1);fclose(f);return r;
}
int beagle_wma_to_wav(const char *in,const char *out,int64_t max,volatile int *cancel,beagle_wma_info *info){
 if(info)memset(info,0,sizeof(*info));if(!out)return BEAGLE_WMA_DAMAGED;
 FILE *f;size_t n;uint8_t prefix[30];int r=open_input(in,&f,&n,prefix);if(r)return r;
 size_t l=strlen(out);char *tmp=malloc(l+16);if(!tmp){fclose(f);return BEAGLE_WMA_NO_SPACE;}
 snprintf(tmp,l+16,"%s.tmp.XXXXXX",out);int fd=mkstemp(tmp);if(fd<0){free(tmp);fclose(f);return BEAGLE_WMA_NO_SPACE;}
 FILE *sink=fdopen(fd,"wb");if(!sink){close(fd);unlink(tmp);free(tmp);fclose(f);return BEAGLE_WMA_NO_SPACE;}
 Input input={NULL,n,0,cancel,f};r=decode(input,prefix,30,NULL,NULL,sink,max,info,0);
 if(fclose(sink)&&!r)r=BEAGLE_WMA_NO_SPACE;fclose(f);
 if(!r&&rename(tmp,out))r=BEAGLE_WMA_NO_SPACE;if(r)unlink(tmp);free(tmp);return r;
}
