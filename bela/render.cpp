/*
 * mavis_scope — streams audio input 0 to the browser over WebSocket.
 *
 * ws://<bela>:5555/scope_control  text   {"event":"connection","sampleRate":..,"blockSize":..} on connect
 * ws://<bela>:5555/scope_data     binary [uint32 seq][float32 x BLOCK] per frame (little-endian)
 *
 * render() only copies samples and hands full frames to WSServer::sendRt(),
 * which queues them to a non-real-time thread that does the networking.
 */
#include <Bela.h>
#include <libraries/WSServer/WSServer.h>
#include <cstdint>
#include <string>

static constexpr unsigned int kPort = 5555;
static constexpr unsigned int kBlock = 512;        // samples per frame (~11.6 ms @ 44.1 kHz)
static constexpr unsigned int kInputChannel = 0;   // Mavis is mono: use the left input
static constexpr bool kPassthrough = true;         // also send the input to Bela's audio out

struct Frame {
	uint32_t seq;
	float samples[kBlock];
};

static WSServer gServer;
static Frame gFrame;
static unsigned int gFill = 0;
static float gSampleRate = 44100.f;

bool setup(BelaContext* context, void*)
{
	if(context->audioInChannels <= kInputChannel) {
		fprintf(stderr, "Need at least %u audio input channel(s)\n", kInputChannel + 1);
		return false;
	}
	gSampleRate = context->audioSampleRate;

	gServer.setup(kPort);
	// Data: binary, server -> client only. The receive callback must exist (WSServer calls it unconditionally).
	gServer.addAddress("scope_data", [](std::string, void*, int) {}, nullptr, nullptr, true);
	// Control: on connect, tell the client the stream format.
	gServer.addAddress("scope_control",
		[](std::string, void*, int) {},
		[](std::string address) {
			std::string msg = "{\"event\":\"connection\",\"sampleRate\":" + std::to_string(gSampleRate) +
				",\"blockSize\":" + std::to_string(kBlock) + "}";
			gServer.sendNonRt(address.c_str(), msg.c_str());
		},
		nullptr, false);

	printf("mavis_scope: streaming input %u at %.0f Hz on port %u\n", kInputChannel, gSampleRate, kPort);
	return true;
}

void render(BelaContext* context, void*)
{
	for(unsigned int n = 0; n < context->audioFrames; ++n) {
		float in = audioRead(context, n, kInputChannel);
		gFrame.samples[gFill++] = in;
		if(gFill == kBlock) {
			gServer.sendRt("scope_data", &gFrame, sizeof(gFrame));
			gFrame.seq++;
			gFill = 0;
		}
		if(kPassthrough)
			for(unsigned int ch = 0; ch < context->audioOutChannels; ++ch)
				audioWrite(context, n, ch, in);
	}
}

void cleanup(BelaContext*, void*)
{
}
