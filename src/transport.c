// Thin libcurl multi adapter. Blood owns provider formats, credentials,
// stream framing, limits on turns and the lifecycle of each transfer.
// Calls are serialized under the server runtime mutex.
#include <curl/curl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

typedef struct {
    CURLM *multi;
    CURL *easy;
    struct curl_slist *headers;
    char *bytes;
    size_t size, capacity, offset, limit;
    int done;
} Transfer;

static Transfer transfers[16];
static const int slots = sizeof(transfers) / sizeof(transfers[0]);

// One curl_multi_perform burst. Blood's feed separately counts all bytes
// in the reply across calls that drain and reuse this allocation.
static const size_t burst_limit = 16u * 1024 * 1024;

static size_t receive(char *bytes, size_t width, size_t count, void *ctx) {
    Transfer *t = ctx;
    if (!count || !width || count > SIZE_MAX / width) return 0;
    size_t n = width * count;
    if (n > t->limit - t->size) {
        t->done = -2;
        return 0;
    }
    if (t->capacity < t->size + n) {
        size_t cap = (t->size + n) * 2;
        if (cap > t->limit) cap = t->limit;
        char *buf = realloc(t->bytes, cap);
        if (!buf) return 0;
        t->bytes = buf;
        t->capacity = cap;
    }
    memcpy(t->bytes + t->size, bytes, n);
    t->size += n;
    return n;
}

void bw_disconnect(int32_t id) {
    if (id <= 0 || id > slots) return;
    Transfer *t = &transfers[id - 1];
    if (t->multi && t->easy) curl_multi_remove_handle(t->multi, t->easy);
    if (t->easy) curl_easy_cleanup(t->easy);
    if (t->multi) curl_multi_cleanup(t->multi);
    curl_slist_free_all(t->headers);
    free(t->bytes);
    *t = (Transfer){0};
}

// Let libcurl interpret the operator's proxy variables, including wildcard
// and address exclusions. Disable proxies outright for local model endpoints.
static int proxy_policy(CURL *easy, const char *address) {
    CURLU *url = curl_url();
    char *host = NULL;
    if (!url) return 0;
    int ok = curl_url_set(url, CURLUPART_URL, address, 0) == CURLUE_OK &&
             curl_url_get(url, CURLUPART_HOST, &host, 0) == CURLUE_OK;
    if (ok) {
        size_t len = strlen(host);
        if (len && host[len - 1] == '.') host[--len] = 0;
        if (!strcasecmp(host, "localhost") || (len > 10 && !strcasecmp(host + len - 10, ".localhost")) ||
            !strcmp(host, "127.0.0.1") || !strcmp(host, "[::1]") || !strcmp(host, "::1") ||
            !strcasecmp(host, "host.docker.internal")) {
            ok = curl_easy_setopt(easy, CURLOPT_PROXY, "") == CURLE_OK;
        }
    }
    curl_free(host);
    curl_url_cleanup(url);
    return ok;
}

int32_t bw_connect(const char *url, size_t n, const char *headers, size_t h,
                   const char *body, size_t len) {
    if (!((n >= 7 && !memcmp(url, "http://", 7)) || (n >= 8 && !memcmp(url, "https://", 8)))) return 0;
    static int ready = 0;
    if (!ready && curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) return 0;
    ready = 1;
    int i = 0;
    while (i < slots && transfers[i].easy) ++i;
    if (i == slots || memchr(url, 0, n) || memchr(headers, 0, h)) return 0;
    Transfer *t = &transfers[i];
    char *address = strndup(url, n), *lines = strndup(headers, h), *rest = lines;
    t->multi = curl_multi_init();
    t->easy = curl_easy_init();
    if (!address || !lines || !t->multi || !t->easy) goto fail;
    int system_one = !strcmp(address, "https://api.typesafe.ai/v1/systemone");
    t->limit = system_one ? 65536 : burst_limit;
    while (rest) {
        char *field = strsep(&rest, "\n");
        if (!*field) continue;
        struct curl_slist *list = curl_slist_append(t->headers, field);
        if (!list) goto fail;
        t->headers = list;
    }
#define SET(name, v) if (curl_easy_setopt(t->easy, CURLOPT_##name, (v)) != CURLE_OK) goto fail
#if LIBCURL_VERSION_NUM >= 0x075500
    SET(PROTOCOLS_STR, "http,https");
#else
    SET(PROTOCOLS, (long)(CURLPROTO_HTTP | CURLPROTO_HTTPS));
#endif
    SET(URL, address);
    SET(HTTPHEADER, t->headers);
    SET(NOSIGNAL, 1L);
    SET(CONNECTTIMEOUT, 15L);
    // Blood tracks inactivity and the remaining turn budget independently.
    SET(TIMEOUT, system_one ? 15L : 3600L);
    SET(FOLLOWLOCATION, 0L);
    if (!proxy_policy(t->easy, address)) goto fail;
    SET(WRITEFUNCTION, receive);
    SET(WRITEDATA, t);
    SET(POSTFIELDSIZE_LARGE, (curl_off_t)len);
    SET(COPYPOSTFIELDS, body);
#undef SET
    if (curl_multi_add_handle(t->multi, t->easy) != CURLM_OK) goto fail;
    free(address);
    free(lines);
    return i + 1;
fail:
    free(address);
    free(lines);
    bw_disconnect(i + 1);
    return 0;
}

int32_t bw_status(int32_t id) {
    if (id <= 0 || id > slots || !transfers[id - 1].easy) return 0;
    long status = 0;
    curl_easy_getinfo(transfers[id - 1].easy, CURLINFO_RESPONSE_CODE, &status);
    return (int32_t)status;
}

uint64_t bw_retry_after(int32_t id) {
    if (id <= 0 || id > slots || !transfers[id - 1].easy) return 0;
    curl_off_t seconds = 0;
    curl_easy_getinfo(transfers[id - 1].easy, CURLINFO_RETRY_AFTER, &seconds);
    return seconds > 0 ? (uint64_t)seconds : 0;
}

// Positive is data, zero means pending. End returns a negative HTTP status
// or -(1000 + CURLcode) for transport failures.
int32_t bw_receive(int32_t id, char *out, size_t cap) {
    if (id <= 0 || id > slots) return -1;
    Transfer *t = &transfers[id - 1];
    if (!t->easy) return -1;
    if (!t->size && !t->done) {
        int active = 0;
        if (curl_multi_perform(t->multi, &active) != CURLM_OK) return -1;
        if (t->done == -2) return -2;
        if (!active) {
            long status = 0;
            int left = 0;
            CURLMsg *m = curl_multi_info_read(t->multi, &left);
            curl_easy_getinfo(t->easy, CURLINFO_RESPONSE_CODE, &status);
            t->done = m && m->msg == CURLMSG_DONE ?
                (m->data.result == CURLE_OK && status > 0 ? -(int)status : -1000-(int)m->data.result) : -1;
        }
    }
    size_t n = t->size - t->offset;
    if (!n) return t->done;
    if (n > cap) n = cap;
    memcpy(out, t->bytes + t->offset, n);
    t->offset += n;
    if (t->offset == t->size) t->size = t->offset = 0;
    return (int32_t)n;
}
