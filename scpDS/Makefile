# scpDS - WiFi FTP server for Nintendo DSi/DS (BlocksDS)

BLOCKSDS	?= /opt/blocksds/core

NAME		:= scpDS
GAME_TITLE	:= scpDS
GAME_SUBTITLE	:= WiFi FTP file manager
GAME_AUTHOR	:= Built with BlocksDS

SOURCEDIRS	:= source
# USE_FILE32API: minizip uses plain fopen/fseek (FAT32 files are < 4 GB)
DEFINES		:= -DPLATFORM_NDS -DUSE_FILE32API

# DSWiFi: use the patched build in dswifi-patched/ (tools/build_dswifi.sh,
# bigger TCP receive window = faster uploads) unless STOCK_DSWIFI=1.
PATCHED_DSWIFI	:= $(CURDIR)/dswifi-patched
ifeq ($(STOCK_DSWIFI)$(wildcard $(PATCHED_DSWIFI)/arm7_dswifi.elf),$(PATCHED_DSWIFI)/arm7_dswifi.elf)
    DSWIFI_DIR	:= $(PATCHED_DSWIFI)/libs/dswifi
    ARM7ELF	:= $(PATCHED_DSWIFI)/arm7_dswifi.elf
else
    DSWIFI_DIR	:= $(BLOCKSDS)/libs/dswifi
    ARM7ELF	:= $(BLOCKSDS)/sys/arm7/main_core/arm7_dswifi.elf
endif

# zlib comes from the toolchain-gcc-arm-none-eabi-zlib package (docker/Dockerfile)
LIBS		:= -ldswifi9 -lnds9 -lz
LIBDIRS		:= $(DSWIFI_DIR) $(BLOCKSDS)/libs/libnds

# Keep WiFi from transmitting while the SD card is busy (see source/sdlock.c)
LDFLAGS		:= -Wl,--wrap=fifoMutexAcquire -Wl,--wrap=fifoMutexRelease \
		   -Wl,--wrap=Wifi_TransmitFunctionLink

include $(BLOCKSDS)/sys/default_makefiles/rom_arm9/Makefile
